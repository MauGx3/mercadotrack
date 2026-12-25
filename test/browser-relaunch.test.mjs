/**
 * When the browser is launched again. A stub stands in for Playwright: no
 * Chromium and no network. Each test imports its own copy of the adapter.
 */
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

process.env.MT_CONFIG = join(tmpdir(), 'mercadotrack-no-such-config.json');

const dataUrl = (js) => `data:text/javascript,${encodeURIComponent(js)}`;
const playwright = dataUrl('export const chromium = { launch: () => globalThis.launchStub() };');
register(
  dataUrl(`
    export const resolve = (specifier, context, next) =>
      specifier === 'playwright'
        ? { url: ${JSON.stringify(playwright)}, shortCircuit: true }
        : next(specifier, context);
  `)
);

const HTML =
  '<script type="application/ld+json">' +
  '{"@type":"Product","name":"Fone","offers":{"price":90}}</script>';

function stubBrowser() {
  const page = {
    setDefaultTimeout() {},
    route: async () => {},
    goto: async () => {},
    waitForTimeout: async () => {},
    content: async () => HTML,
  };
  const browser = {
    closed: false,
    on: (event, listener) => (browser.disconnect = listener),
    newContext: async () => {
      if (browser.closed) throw new Error('browser is closed');
      return { newPage: async () => page, close: async () => {} };
    },
    close: async () => {
      browser.closed = true;
    },
  };
  return browser;
}

let copy = 0;
/** A fresh adapter, and the browsers it launched. `launch` may throw or wait. */
async function setup(launch = async () => {}) {
  const browsers = [];
  const stats = { launches: 0 };
  globalThis.launchStub = async () => {
    await launch(++stats.launches);
    browsers.push(stubBrowser());
    return browsers.at(-1);
  };
  const adapter = await import(`../lib/sources/browser.mjs?copy=${++copy}`);
  const check = async () => (await adapter.fetchProduct('https://example.invalid/')).price;
  return { ...adapter, check, browsers, stats };
}

test('a failed launch is tried again on the next call', async () => {
  // Each launch makes two attempts: Chrome, then Playwright's Chromium.
  const s = await setup(async (n) => {
    if (n <= 2) throw new Error('no browser');
  });
  await assert.rejects(s.check(), /Could not launch a browser/);
  assert.equal(await s.check(), 90);
  assert.equal(await s.check(), 90);
  assert.equal(s.browsers.length, 1);
});

test('concurrent callers share one launch, also when it fails', async () => {
  const s = await setup(async (n) => {
    if (n <= 2) throw new Error('no browser');
  });
  const failed = await Promise.allSettled([s.check(), s.check(), s.check()]);
  assert.deepEqual(failed.map((r) => r.status), ['rejected', 'rejected', 'rejected']);
  assert.equal(s.stats.launches, 2);
  assert.deepEqual(await Promise.all([s.check(), s.check(), s.check()]), [90, 90, 90]);
  assert.equal(s.stats.launches, 3);
});

test('a disconnected browser is replaced, and its late event keeps the new one', async () => {
  const s = await setup();
  await s.check();
  s.browsers[0].disconnect();
  await s.check();
  assert.equal(s.browsers.length, 2);
  s.browsers[0].disconnect();
  await s.check();
  assert.equal(s.browsers.length, 2);
});

test('closing during a launch closes that browser and keeps a newer one', async () => {
  let finishFirst;
  const s = await setup((n) => n === 1 && new Promise((r) => (finishFirst = r)));
  const first = s.check().catch(() => {});
  while (!finishFirst) await new Promise((r) => setImmediate(r));

  const closing = s.closeBrowser();
  assert.equal(await s.check(), 90); // launched while the first one is still starting
  finishFirst();
  await Promise.all([first, closing]);

  assert.deepEqual(s.browsers.map((b) => b.closed), [false, true]);
  assert.equal(await s.check(), 90);
  assert.equal(s.browsers.length, 2);
});
