/**
 * Runs the real public/app.js on a small DOM stub: no browser, no server.
 * Timers are mocked and every request is answered by hand, so order is exact.
 */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, mock, test } from 'node:test';

class El {
  constructor() {
    Object.assign(this, { style: {}, dataset: {}, children: [], listeners: {}, value: '' });
    const names = new Set();
    this.classList = {
      add: (n) => names.add(n),
      remove: (n) => names.delete(n),
      contains: (n) => names.has(n),
    };
    this.html = '';
  }
  set innerHTML(v) { this.html = v; this.children = []; }
  get innerHTML() { return this.html; }
  append(...c) { this.children.push(...c); }
  remove() {}
  setAttribute() {}
  addEventListener(type, fn) { this.listeners[type] = fn; }
  fire(type) { return this.listeners[type]({ currentTarget: this, preventDefault() {} }); }
}

let els, requests, instance = 0;
const $ = (sel) => els.get(sel) ?? els.set(sel, new El()).get(sel);

const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
const advance = async (ms) => { mock.timers.tick(ms); await flush(); };

const open = (method, path) =>
  requests.filter((r) => !r.done && r.method === method && r.path === path);
async function reply(method, path, data, ok = true) {
  const [req] = open(method, path);
  assert.ok(req, `no open ${method} ${path}`);
  req.done = true;
  req.resolve({ ok, status: ok ? 200 : 500, json: async () => data });
  await flush();
}

const item = (id, price, extra = {}) => ({
  id, title: `Item ${id}`, active: 1, target_price: null, drop_pct: null,
  currentPrice: price, stats: { n: 1, median: price }, ...extra,
});
const watchlist = () => $('#watchlist').children.map((li) => li.innerHTML).join('');
const toasts = () => $('#toasts').children.map((t) => t.textContent);
const checkAll = async () => { $('#btn-check-all').fire('click'); await flush(); };

beforeEach(async () => {
  els = new Map();
  requests = [];
  mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  globalThis.document = {
    activeElement: null,
    querySelector: $,
    querySelectorAll: () => [],
    createElement: () => new El(),
    createElementNS: () => new El(),
    addEventListener() {},
  };
  globalThis.ResizeObserver = class { observe() {} };
  globalThis.fetch = (path, { method = 'GET', body } = {}) =>
    new Promise((resolve) => {
      if (path === '/api/status') {
        const status = { scheduler: { running: false }, unseenAlerts: 0 };
        return resolve({ ok: true, json: async () => status });
      }
      requests.push({ method, path, body: body && JSON.parse(body), resolve });
    });

  await import(`../public/app.js?run=${++instance}`);
  await flush();
  await reply('GET', '/api/items', { items: [item(1, 100), item(2, 200)] });
  await reply('GET', '/api/items/1', { item: item(1, 100), history: [] });
});
afterEach(() => mock.timers.reset());

test('prices show up while check-all is still running', async () => {
  await checkAll();
  await advance(5000);
  await reply('GET', '/api/items', { items: [item(1, 77), item(2, 200)] });

  assert.equal(open('POST', '/api/check-all').length, 1);
  assert.match(watchlist(), /R\$ 77/);
});

test('progress leaves the detail panel alone', async () => {
  await checkAll();
  $('#d-target').value = '90';
  const price = $('#d-price').textContent;
  await advance(5000);
  await reply('GET', '/api/items', { items: [item(1, 77), item(2, 200)] });

  assert.equal($('#d-target').value, '90');
  assert.equal($('#d-price').textContent, price);
});

test('progress reads never overlap and survive an error', async () => {
  await checkAll();
  await advance(4999);
  assert.equal(open('GET', '/api/items').length, 0);
  await advance(1);
  await advance(20000);
  assert.equal(open('GET', '/api/items').length, 1);

  await reply('GET', '/api/items', { error: 'boom' }, false);
  assert.deepEqual(toasts(), []);
  await advance(5000);
  assert.equal(open('GET', '/api/items').length, 1);
});

test('progress stops with the run and a late reply is ignored', async () => {
  await checkAll();
  await advance(5000);
  const [late] = open('GET', '/api/items');
  late.done = true; // still unanswered, but no longer the one reply() picks

  await reply('POST', '/api/check-all', { ok: 2, total: 2, failed: 0, alerts: 0 });
  await reply('GET', '/api/items', { items: [item(1, 55), item(2, 200)] });
  await reply('GET', '/api/items/1', { item: item(1, 55), history: [] });
  late.resolve({ ok: true, json: async () => ({ items: [item(1, 77), item(2, 200)] }) });
  await flush();
  await advance(60000);

  assert.match(watchlist(), /R\$ 55/);
  assert.equal(open('GET', '/api/items').length, 0);
  assert.deepEqual(toasts(), ['2/2 atualizados']);
});

test('a progress reply from before a delete does not bring the item back', async () => {
  await checkAll();
  await advance(5000);
  const [stale] = open('GET', '/api/items');
  stale.done = true; // still unanswered, but no longer the one reply() picks

  globalThis.confirm = () => true;
  $('#d-delete').fire('click');
  await reply('DELETE', '/api/items/1', { ok: true });
  await reply('GET', '/api/items', { items: [item(2, 200)] });
  stale.resolve({ ok: true, json: async () => ({ items: [item(1, 77), item(2, 200)] }) });
  await flush();
  assert.doesNotMatch(watchlist(), /Item 1/);

  await advance(5000);
  await reply('GET', '/api/items', { items: [item(2, 66)] });
  assert.match(watchlist(), /R\$ 66/);
});

test('progress also stops when check-all fails', async () => {
  await checkAll();
  await reply('POST', '/api/check-all', { error: 'falhou' }, false);
  await advance(60000);

  assert.equal(open('GET', '/api/items').length, 0);
  assert.equal($('#btn-check-all').disabled, false);
});

test('a skipped run says a check is already in progress', async () => {
  await checkAll();
  await reply('POST', '/api/check-all', { skipped: true, reason: 'already running', items: [] });

  assert.equal(toasts().length, 1);
  assert.match(toasts()[0], /Já há uma verificação em andamento/);
});

async function finishCheckAll(changes) {
  await checkAll();
  await reply('POST', '/api/check-all', { ok: 2, total: 2, failed: 0, alerts: 0 });
  await reply('GET', '/api/items', { items: [item(1, 55, changes), item(2, 200)] });
  await reply('GET', '/api/items/1', { item: item(1, 55, changes), history: [] });
}

test('a refresh skips only the settings input that has focus', async () => {
  document.activeElement = $('#d-target');
  $('#d-target').value = '9';
  await finishCheckAll({ target_price: 80, drop_pct: 5, active: 0 });
  assert.equal($('#d-target').value, '9');
  assert.equal($('#d-drop').value, 5);
  assert.equal($('#d-active').checked, false);
  assert.match($('#d-price').textContent, /55/);

  document.activeElement = null;
  await finishCheckAll({ target_price: 80 });
  assert.equal($('#d-target').value, 80);
});

test('an item paused during the run is not re-activated by the next edit', async () => {
  document.activeElement = $('#d-active'); // a click leaves the focus there
  await finishCheckAll({ active: 0 });
  assert.equal($('#d-active').checked, false);

  $('#d-target').value = '90';
  $('#d-target').fire('input');
  await advance(550);
  assert.equal(open('PATCH', '/api/items/1')[0].body.active, false);
});

test('a refresh keeps an edit until its save is answered', async () => {
  $('#d-target').value = '90';
  $('#d-target').fire('input');
  await finishCheckAll();
  assert.equal($('#d-target').value, '90');

  await advance(550);
  await finishCheckAll();
  assert.equal($('#d-target').value, '90');
  assert.equal(open('PATCH', '/api/items/1')[0].body.targetPrice, '90');

  await reply('PATCH', '/api/items/1', { item: item(1, 55, { target_price: 90 }) });
  await finishCheckAll();
  assert.equal($('#d-target').value, '');
});

test('switching items saves the pending edit to the item it was typed for', async () => {
  $('#d-target').value = '90';
  $('#d-target').fire('input');
  $('#watchlist').children[1].fire('click');
  await flush();
  await reply('GET', '/api/items/2', { item: item(2, 200, { target_price: 150 }), history: [] });

  assert.equal(open('PATCH', '/api/items/1')[0].body.targetPrice, '90');
  assert.equal($('#d-target').value, 150);
  await advance(5000);
  assert.equal(open('PATCH', '/api/items/2').length, 0);
});

test('going to another item and back before it loads keeps the edit', async () => {
  $('#d-target').value = '90';
  $('#d-target').fire('input');
  $('#watchlist').children[1].fire('click');
  assert.equal(open('PATCH', '/api/items/1')[0]?.body.targetPrice, '90');
  assert.ok(
    requests.findIndex((r) => r.method === 'PATCH') <
      requests.findIndex((r) => r.path === '/api/items/2')
  );

  const saved = item(1, 100, { target_price: 90 });
  $('#watchlist').children[0].fire('click');
  await reply('PATCH', '/api/items/1', { item: saved });
  await reply('GET', '/api/items/2', { item: item(2, 200), history: [] });
  await reply('GET', '/api/items/1', { item: saved, history: [] });
  assert.equal($('#d-target').value, 90);

  $('#d-drop').value = '5';
  $('#d-drop').fire('input');
  await advance(550);
  const [{ body }] = open('PATCH', '/api/items/1');
  assert.deepEqual([body.targetPrice, body.dropPct], [90, '5']);
});

test('an edit made while the next item loads is saved to the item still shown', async () => {
  $('#watchlist').children[1].fire('click');
  $('#d-target').value = '90';
  $('#d-target').fire('input');
  await reply('GET', '/api/items/2', { item: item(2, 200, { target_price: 150 }), history: [] });

  assert.equal(open('PATCH', '/api/items/1')[0]?.body.targetPrice, '90');
  assert.equal($('#d-target').value, 150);
});

test('a late reply for an item no longer selected is ignored', async () => {
  const [first, second] = $('#watchlist').children;
  second.fire('click');
  first.fire('click');
  await reply('GET', '/api/items/1', { item: item(1, 100), history: [] });
  await reply('GET', '/api/items/2', { item: item(2, 200), history: [] });
  assert.equal($('#d-title').textContent, 'Item 1');
  assert.match($('#d-price').textContent, /100/);

  second.fire('click');
  first.fire('click');
  await reply('GET', '/api/items/2', { error: 'boom' }, false);
  assert.deepEqual(toasts(), []);
});
