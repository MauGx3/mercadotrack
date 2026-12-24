import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, beforeEach, test } from 'node:test';

const directory = mkdtempSync(join(tmpdir(), 'mercadotrack-api-'));
after(() => rmSync(directory, { recursive: true, force: true }));
process.env.MT_CONFIG = join(directory, 'config.json');
writeFileSync(process.env.MT_CONFIG, JSON.stringify({ ml: { accessToken: 'dummy' } }));

const { config } = await import('../lib/config.mjs');
const { fetchProduct } = await import('../lib/sources/api.mjs');
const { fetchForItem } = await import('../lib/sources/index.mjs');

const ID = 'MLB12345678';
const winner = {
  item_id: 'MLB9999999999',
  price: 199.9,
  original_price: 249.9,
  currency_id: 'USD',
  shipping: { free_shipping: true },
};

beforeEach(() => {
  config.source = 'auto';
});

/** Answers each API path from `replies`; anything not listed is a 403. */
function stubApi(t, replies) {
  t.mock.method(globalThis, 'fetch', async (url) => {
    const { pathname } = new URL(url);
    return pathname in replies
      ? new Response(JSON.stringify(replies[pathname]))
      : new Response('{}', { status: 403 });
  });
}

const catalog = (results) => ({
  [`/products/${ID}`]: { name: 'Fone', pictures: [] },
  [`/products/${ID}/items`]: { results },
});

test('a catalog product uses the winning item when it can be read', async (t) => {
  stubApi(t, {
    ...catalog([winner]),
    [`/items/${winner.item_id}`]: { price: 150, currency_id: 'BRL', status: 'paused' },
  });
  const snap = await fetchProduct(ID, 'product');
  assert.equal(snap.price, 150);
  assert.equal(snap.listPrice, null);
  assert.equal(snap.currency, 'BRL');
  assert.equal(snap.freeShipping, false);
  assert.equal(snap.available, false);
});

test('a catalog product uses the winner entry when its item call fails', async (t) => {
  stubApi(t, catalog([winner]));
  const snap = await fetchProduct(ID, 'product');
  assert.equal(snap.title, 'Fone');
  assert.equal(snap.price, 199.9);
  assert.equal(snap.listPrice, 249.9);
  assert.equal(snap.currency, 'USD');
  assert.equal(snap.freeShipping, true);
  assert.equal(snap.available, true);
});

for (const [name, replies] of [
  ['there is no winner', catalog([])],
  ['the winner list cannot be read', { [`/products/${ID}`]: { name: 'Fone' } }],
  ['the winner has no price', catalog([{ item_id: winner.item_id }])],
]) {
  test(`a catalog product throws when ${name}`, async (t) => {
    stubApi(t, replies);
    await assert.rejects(fetchProduct(ID, 'product'), /no price.*MLB12345678/i);
  });
}

test('source "auto" falls back to the browser when a catalog product has no price', async (t) => {
  stubApi(t, catalog([]));
  // The router warns right before it opens the browser. Stop it there.
  t.mock.method(console, 'warn', (message) => {
    throw new Error(message);
  });
  await assert.rejects(
    fetchForItem({ ml_id: ID, url: `https://www.mercadolivre.com.br/x/p/${ID}` }),
    /falling back to browser/
  );
});
