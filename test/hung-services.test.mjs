/**
 * Services that accept the connection and never answer, or answer late. Each case
 * runs in its own process, against a local server that stands in for the API and
 * for Telegram, with a stub in place of the browser and shortened limits.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const EXPIRED = {
  clientId: 'id',
  clientSecret: 'secret',
  accessToken: 'old',
  refreshToken: 'old-refresh',
  tokenExpiresAt: 1,
};
const NEW_TOKENS = { access_token: 'new', refresh_token: 'new-refresh', expires_in: 21600 };

const dataUrl = (js) => `data:text/javascript,${encodeURIComponent(js)}`;

/** Loaded before the app: local server, stub browser, short limits. */
const preload = (port) => {
  const browser = dataUrl(`
    export const fetchProduct = async () => ({ title: 'Fone', price: 90, source: 'browser:stub' });
    export const searchProducts = async () => [{ title: 'Fone', price: 90 }];
    export const closeBrowser = async () => {};
  `);
  const hooks = dataUrl(`
    export const resolve = (specifier, context, next) =>
      specifier === './browser.mjs'
        ? { url: ${JSON.stringify(browser)}, shortCircuit: true }
        : next(specifier, context);
  `);
  return dataUrl(`
    import { register } from 'node:module';
    register(${JSON.stringify(hooks)});
    const { limits } = await import(${JSON.stringify(new URL('../lib/util.mjs', import.meta.url).href)});
    Object.assign(limits, { telegramMs: 300, apiMs: 300, refreshWaitMs: 300, refreshExitMs: 1500 });
    const realFetch = globalThis.fetch;
    globalThis.fetch = (url, init) =>
      realFetch(String(url).replace(/^https:\\/\\/[^/]+/, 'http://127.0.0.1:${port}'), init);
  `);
};

/** `handler(req, res)` may simply not answer. Resolves to { code, out, ms, requests, config }. */
async function run(t, { handler, config, args }) {
  const dir = mkdtempSync(join(tmpdir(), 'mercadotrack-hung-'));
  const requests = [];
  const server = createServer((req, res) => {
    req.resume();
    requests.push(req.url);
    handler(req, res);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => {
    server.closeAllConnections();
    server.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const configPath = join(dir, 'config.json');
  writeFileSync(configPath, JSON.stringify({ notify: { desktop: false }, ...config }));
  const started = Date.now();
  const child = spawn(
    process.execPath,
    ['--no-warnings', '--import', preload(server.address().port), ...args],
    {
      cwd: root,
      env: { PATH: process.env.PATH, MT_CONFIG: configPath, MT_DB: join(dir, 'test.db') },
      timeout: 10_000,
    }
  );
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (out += d));
  const code = await new Promise((r) => child.on('close', r));
  return {
    code,
    out,
    ms: Date.now() - started,
    requests,
    config: JSON.parse(readFileSync(configPath, 'utf8')),
  };
}

const script = (js) => ['--input-type=module', '--eval', js];
const hang = () => {};
const reply = (res, body) => {
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(body));
};
const hangOnly = (path) => (req, res) => {
  if (req.url === path) return;
  if (req.url.endsWith('/items')) return reply(res, { results: [{ item_id: 'MLB7654321' }] });
  reply(res, { name: 'Fone', title: 'Fone', price: 80, status: 'active' });
};
const ADD_ITEM = `
  import { addItem } from './lib/db.mjs';
  import { checkItem } from './lib/poller.mjs';
  const { item } = addItem({
    mlId: 'MLB1234567', url: 'https://example.invalid/MLB-1234567', title: 'Fone', targetPrice: 100,
  });
`;

test('a Telegram that never answers is given up on, and the alert stays stored', async (t) => {
  const r = await run(t, {
    handler: hang,
    config: {
      source: 'browser',
      notify: { desktop: false, telegram: { enabled: true, botToken: 'x', chatId: '1' } },
    },
    args: script(`${ADD_ITEM}
      import { listAlerts } from './lib/db.mjs';
      const res = await checkItem(item.id);
      console.log('ok', res.ok, 'stored', listAlerts().length);
    `),
  });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /\[notify\] telegram failed: .*timeout/);
  assert.match(r.out, /ok true stored 1/);
  assert.equal(r.requests.length, 1);
});

for (const path of ['/products/MLB1234567', '/products/MLB1234567/items', '/items/MLB7654321']) {
  test(`auto falls back to the browser when ${path} never answers`, async (t) => {
    const r = await run(t, {
      handler: hangOnly(path),
      config: { ml: { accessToken: 'token' } },
      args: script(`
        import { fetchForItem } from './lib/sources/index.mjs';
        const snap = await fetchForItem({
          ml_id: 'https://www.mercadolivre.com.br/p/MLB1234567', url: 'https://example.invalid/',
        });
        console.log(snap.source, snap.price);
      `),
    });
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /browser:stub 90/);
  });
}

test('auto falls back to the browser when a secondary connection fails', async (t) => {
  const r = await run(t, {
    handler: (req, res) => {
      if (req.url.endsWith('/items')) return res.destroy();
      reply(res, { name: 'Fone' });
    },
    config: { ml: { accessToken: 'token' } },
    args: script(`
      import { fetchForItem } from './lib/sources/index.mjs';
      const snap = await fetchForItem({
        ml_id: 'https://www.mercadolivre.com.br/p/MLB1234567', url: 'https://example.invalid/',
      });
      console.log(snap.source, snap.price);
    `),
  });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /API failed for MLB1234567 \(fetch failed\)/);
  assert.match(r.out, /browser:stub 90/);
});

test('auto falls back to the browser when a search never answers', async (t) => {
  const r = await run(t, {
    handler: hang,
    config: { ml: { accessToken: 'token' } },
    args: script(`
      import { search } from './lib/sources/index.mjs';
      console.log('results', (await search('fone')).length);
    `),
  });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /results 1/);
});

test('a late refresh is shared, does not hold the callers, and still saves the tokens', async (t) => {
  const r = await run(t, {
    handler: (req, res) => setTimeout(() => reply(res, NEW_TOKENS), 900),
    config: { ml: EXPIRED },
    args: script(`
      import { fetchForItem } from './lib/sources/index.mjs';
      const item = { ml_id: 'MLB1234567', url: 'https://example.invalid/' };
      const started = Date.now();
      const snaps = await Promise.all([fetchForItem(item), fetchForItem(item)]);
      console.log(snaps.map((s) => s.source).join(), 'early', Date.now() - started < 800);
    `),
  });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /browser:stub,browser:stub early true/);
  assert.deepEqual(r.requests, ['/oauth/token']);
  assert.equal(r.config.ml.accessToken, 'new');
  assert.equal(r.config.ml.refreshToken, 'new-refresh');
});

test('a refresh that fails late is logged, not an unhandled rejection', async (t) => {
  const r = await run(t, {
    handler: (req, res) => setTimeout(() => res.destroy(), 700),
    config: { ml: EXPIRED },
    args: script(`
      import { fetchForItem } from './lib/sources/index.mjs';
      await fetchForItem({ ml_id: 'MLB1234567', url: 'https://example.invalid/' });
    `),
  });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /\[api\] token refresh failed/);
});

/** Puts one item in the database, then runs the real bin/check.mjs. */
const CHECK = script(`${ADD_ITEM} await import('./bin/check.mjs');`);

test('bin/check.mjs waits for a pending refresh before exiting', async (t) => {
  const r = await run(t, {
    handler: (req, res) => setTimeout(() => reply(res, NEW_TOKENS), 900),
    config: { ml: EXPIRED },
    args: CHECK,
  });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /1\/1 ok/);
  assert.equal(r.config.ml.refreshToken, 'new-refresh');
});

test('bin/check.mjs exits even if the refresh never answers', async (t) => {
  const r = await run(t, { handler: hang, config: { ml: EXPIRED }, args: CHECK });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /token não renovado/);
  assert.ok(r.ms < 8000, `took ${r.ms} ms`);
});
