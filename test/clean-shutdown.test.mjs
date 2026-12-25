/**
 * Stopping the app must leave everything in mercado.db, quickly. Each case runs
 * the real server or command in its own process, with a stub for the browser.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const dataUrl = (js) => `data:text/javascript,${encodeURIComponent(js)}`;

/**
 * Stands in for lib/sources/browser.mjs. A url with "lento" loads until the
 * browser closes and then fails, as a real page does. BROWSER=stuck never closes.
 */
const browser = dataUrl(`
  const open = [];
  export const fetchProduct = (url) =>
    url.includes('lento')
      ? new Promise((_, reject) => {
          open.push(reject);
          console.log('carregando');
        })
      : Promise.resolve({ title: 'Fone', price: 90, source: 'browser:stub' });
  export const searchProducts = async () => [];
  export const closeBrowser = async () => {
    if (process.env.BROWSER === 'stuck') await new Promise(() => {});
    for (const reject of open) reject(new Error('Target page has been closed'));
    if (open.length) await new Promise((r) => setTimeout(r, 50));
  };
`);
/** BROWSER=playwright: the real browser.mjs, on a Playwright that exits on Ctrl-C as the real one does. */
const playwright = dataUrl(`
  export const chromium = {
    launch: async ({ handleSIGINT = true }) => {
      let fail;
      if (handleSIGINT) process.on('SIGINT', () => process.exit(130));
      return {
        on() {},
        newContext: () => new Promise((_, reject) => ((fail = reject), console.log('carregando'))),
        close: async () => {
          fail?.(new Error('Target page has been closed'));
          await new Promise((r) => setTimeout(r, 50));
        },
      };
    },
  };
`);
const hooks = dataUrl(`
  const stubs = { './browser.mjs': ${JSON.stringify(browser)}, playwright: ${JSON.stringify(playwright)} };
  export const initialize = (real) => real && delete stubs['./browser.mjs'];
  export const resolve = (specifier, context, next) =>
    stubs[specifier] ? { url: stubs[specifier], shortCircuit: true } : next(specifier, context);
`);
/** REFRESH=ms: the API answers a token refresh after that long, and everything else with an error. */
const preload = dataUrl(`
  import { register } from 'node:module';
  register(${JSON.stringify(hooks)}, { data: process.env.BROWSER === 'playwright' });
  if (process.env.REFRESH) {
    globalThis.fetch = async (url) => {
      if (!String(url).endsWith('/oauth/token')) return new Response('{}', { status: 500 });
      console.log('renovando');
      await new Promise((r) => setTimeout(r, Number(process.env.REFRESH)));
      return Response.json({ access_token: 'new', refresh_token: 'new-refresh', expires_in: 21600 });
    };
  }
`);

const freePort = () =>
  new Promise((resolve) => {
    const s = createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

function setup(t, config) {
  const dir = mkdtempSync(join(tmpdir(), 'mercadotrack-stop-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(
    join(dir, 'config.json'),
    JSON.stringify({ source: 'browser', notify: { desktop: false }, delayBetweenItems: [0, 0], ...config })
  );
  return dir;
}

/** `said(text)` resolves once the process has printed `text`. */
function start(t, dir, args, env = {}) {
  const child = spawn(process.execPath, ['--no-warnings', '--import', preload, ...args], {
    cwd: root,
    env: {
      PATH: process.env.PATH,
      MT_CONFIG: join(dir, 'config.json'),
      MT_DB: join(dir, 'test.db'),
      ...env,
    },
    timeout: 15_000,
    killSignal: 'SIGKILL',
  });
  t.after(() => child.kill('SIGKILL'));
  const p = { child, out: '', err: '' };
  child.stdout.on('data', (d) => (p.out += d));
  child.stderr.on('data', (d) => (p.err += d));
  p.exited = new Promise((r) => child.on('close', (code) => r(code)));
  p.stop = async (signal = 'SIGINT') => {
    const started = Date.now();
    child.kill(signal);
    const code = await p.exited;
    return { code, ms: Date.now() - started };
  };
  p.until = async (what, done) => {
    while (!done()) {
      assert.equal(child.exitCode ?? child.signalCode, null, `exited before ${what}: ${p.err}`);
      await new Promise((r) => setTimeout(r, 5));
    }
  };
  p.said = (text) => p.until(`saying "${text}"`, () => p.out.includes(text));
  return p;
}

async function serve(t, dir, env) {
  const port = await freePort();
  const p = start(t, dir, ['server.mjs'], { MT_PORT: String(port), ...env });
  p.post = (path, body) =>
    fetch(`http://127.0.0.1:${port}${path}`, { method: 'POST', body: JSON.stringify(body ?? {}) });
  await p.said('[poll] first check');
  return p;
}

const ad = (n, slug = 'fone') => `https://produto.mercadolivre.com.br/MLB-100000000${n}-${slug}`;

function counts(path) {
  const db = new DatabaseSync(path);
  try {
    return { ...db.prepare('SELECT (SELECT COUNT(*) FROM items) AS items, COUNT(*) AS prices FROM snapshots').get() };
  } finally {
    db.close();
  }
}

/** What someone gets who follows the README and copies only mercado.db. */
function copyAlone(dir) {
  copyFileSync(join(dir, 'test.db'), join(dir, 'copy.db'));
  return counts(join(dir, 'copy.db'));
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  test(`${signal} leaves every price in the database file`, async (t) => {
    const dir = setup(t);
    const server = await serve(t, dir);
    for (let i = 0; i < 5; i++) await server.post('/api/items', { url: ad(i) });
    for (let i = 0; i < 4; i++) await server.post('/api/check-all');

    const { code, ms } = await server.stop(signal);
    assert.equal(code, 0);
    assert.ok(ms < 1000, `took ${ms} ms`);
    assert.deepEqual(copyAlone(dir), { items: 5, prices: 25 });
    assert.equal(existsSync(join(dir, 'test.db-wal')), false);
  });
}

/** `n` items with one price each; the first one's page then loads until the browser closes. */
async function seedSlow(t, dir, n = 1) {
  const seed = await serve(t, dir);
  for (let i = 1; i <= n; i++) await seed.post('/api/items', { url: ad(i) });
  await seed.stop();
  const db = new DatabaseSync(join(dir, 'test.db'));
  db.prepare('UPDATE items SET url = ? WHERE id = 1').run(ad(1, 'lento'));
  db.close();
}

function errors(dir) {
  const db = new DatabaseSync(join(dir, 'copy.db'));
  try {
    return { ...db.prepare('SELECT error_streak, last_error FROM items WHERE id = 1').get() };
  } finally {
    db.close();
  }
}

const NO_ERRORS = { error_streak: 0, last_error: null };

for (const browser of ['stub', 'playwright']) {
  test(`a page waiting for a check does not hold up Ctrl-C, nor is its item blamed (${browser})`, async (t) => {
    const dir = setup(t);
    await seedSlow(t, dir);

    const server = await serve(t, dir, { BROWSER: browser });
    const waiting = server.post('/api/check-all').catch((err) => err);
    await server.said('carregando');

    const { code, ms } = await server.stop();
    assert.equal(code, 0);
    assert.ok(ms < 1000, `took ${ms} ms`);
    assert.ok((await waiting) instanceof Error);
    assert.equal(server.err, '');
    assert.deepEqual(copyAlone(dir), { items: 1, prices: 1 });
    assert.deepEqual(errors(dir), NO_ERRORS);
  });
}

test('a browser that never closes holds up the exit for about 2 s', async (t) => {
  const dir = setup(t);
  const server = await serve(t, dir, { BROWSER: 'stuck' });
  await server.post('/api/items', { url: ad(1) });

  const { code, ms } = await server.stop();
  assert.equal(code, 0);
  assert.ok(ms < 4000, `took ${ms} ms`);
  assert.deepEqual(copyAlone(dir), { items: 1, prices: 1 });
});

test('a second Ctrl-C exits at once, with the database closed', async (t) => {
  const dir = setup(t);
  const server = await serve(t, dir, { BROWSER: 'stuck' });
  await server.post('/api/items', { url: ad(1) });
  server.child.kill('SIGINT');
  await server.said('encerrando');

  const { code, ms } = await server.stop();
  assert.equal(code, 0);
  assert.ok(ms < 1000, `took ${ms} ms`);
  assert.deepEqual(copyAlone(dir), { items: 1, prices: 1 });
});

test('another process with the database open loses nothing', async (t) => {
  const dir = setup(t);
  const server = await serve(t, dir);
  await server.post('/api/items', { url: ad(1) });

  // Another process, halfway through a write, as a cron check could be.
  const other = new DatabaseSync(join(dir, 'test.db'));
  other.exec('BEGIN IMMEDIATE');
  other.exec("INSERT INTO snapshots (item_id, ts, price) VALUES (1, '2026-01-01', 80)");

  const { code, ms } = await server.stop();
  assert.equal(code, 0);
  assert.ok(ms < 1000, `took ${ms} ms`);
  assert.equal(server.err, '');

  // The -wal file has to stay: copied along, the backup is complete.
  for (const suffix of ['', '-wal', '-shm']) {
    copyFileSync(join(dir, `test.db${suffix}`), join(dir, `all.db${suffix}`));
  }
  assert.deepEqual(counts(join(dir, 'all.db')), { items: 1, prices: 1 });

  other.exec('COMMIT');
  other.close();
  assert.deepEqual(copyAlone(dir), { items: 1, prices: 2 });
});

test('bin/check.mjs leaves every price in the database file', async (t) => {
  const dir = setup(t);
  const server = await serve(t, dir);
  await server.post('/api/items', { url: ad(1) });
  await server.stop();

  const check = start(t, dir, ['bin/check.mjs']);
  assert.equal(await check.exited, 0, check.err);
  assert.deepEqual(copyAlone(dir), { items: 1, prices: 2 });
  assert.equal(existsSync(join(dir, 'test.db-wal')), false);
});

/** bin/check.mjs, with two items, in the pause after the first one. */
async function betweenItems(t, pause, env) {
  const dir = setup(t, { delayBetweenItems: [pause, pause] });
  const seed = await serve(t, dir);
  for (let i = 1; i <= 2; i++) await seed.post('/api/items', { url: ad(i) });
  await seed.stop();

  const check = start(t, dir, ['bin/check.mjs'], env);
  const db = new DatabaseSync(join(dir, 'test.db'));
  const prices = db.prepare('SELECT COUNT(*) AS n FROM snapshots');
  await check.until('the third price', () => prices.get().n === 3);
  db.close();
  return { dir, check };
}

for (const [signal, exitCode] of [['SIGINT', 130], ['SIGTERM', 143]]) {
  for (const browser of ['stub', 'playwright']) {
    test(`${signal} during bin/check.mjs does not blame the item being read (${browser})`, async (t) => {
      const dir = setup(t);
      await seedSlow(t, dir);
      const check = start(t, dir, ['bin/check.mjs'], { BROWSER: browser });
      await check.said('carregando');

      const { code, ms } = await check.stop(signal);
      assert.equal(code, exitCode);
      assert.ok(ms < 1000, `took ${ms} ms`);
      assert.deepEqual(copyAlone(dir), { items: 1, prices: 1 });
      assert.deepEqual(errors(dir), NO_ERRORS);
    });
  }

  test(`${signal} between two items of bin/check.mjs keeps the first price`, async (t) => {
    const { dir, check } = await betweenItems(t, 9);
    const { code, ms } = await check.stop(signal);
    assert.equal(code, exitCode);
    assert.ok(ms < 1000, `took ${ms} ms`);
    assert.deepEqual(copyAlone(dir), { items: 2, prices: 3 });
    assert.equal(existsSync(join(dir, 'test.db-wal')), false);
  });
}

test('no new item is started while the exit waits for a stuck browser', async (t) => {
  const { dir, check } = await betweenItems(t, 1, { BROWSER: 'stuck' });
  const { code } = await check.stop();
  assert.equal(code, 130);
  assert.deepEqual(copyAlone(dir), { items: 2, prices: 3 });
});

test('a second Ctrl-C exits bin/check.mjs at once', async (t) => {
  const dir = setup(t);
  await seedSlow(t, dir);
  const check = start(t, dir, ['bin/check.mjs'], { BROWSER: 'stuck' });
  await check.said('carregando');
  check.child.kill('SIGINT');
  await check.said('interrompido');

  const { code, ms } = await check.stop();
  assert.equal(code, 130);
  assert.ok(ms < 1000, `took ${ms} ms`);
  assert.deepEqual(copyAlone(dir), { items: 1, prices: 1 });
});

/* An answered refresh kills the old refresh token, so its reply must reach config.json. */
const API = {
  source: 'api',
  ml: { clientId: 'id', clientSecret: 'secret', accessToken: 'old', refreshToken: 'old-refresh', tokenExpiresAt: 1 },
};
const savedToken = (dir) => JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8')).ml.refreshToken;

for (const [name, exitCode] of [['server.mjs', 0], ['bin/check.mjs', 130]]) {
  /** The program, with a token refresh just sent that takes `refresh` ms. */
  const refreshing = async (t, refresh) => {
    const dir = setup(t, API);
    const env = { REFRESH: String(refresh) };
    const server = await serve(t, dir, name === 'server.mjs' ? env : {});
    if (name === 'server.mjs') {
      server.post('/api/items', { url: ad(1) }).catch(() => {});
      await server.said('renovando');
      return { dir, p: server };
    }
    await server.stop();
    const db = new DatabaseSync(join(dir, 'test.db'));
    db.exec("INSERT INTO items (ml_id, url, title, created_at) VALUES ('MLB1000000001', 'x', 'Fone', '2026-01-01')");
    db.close();
    const check = start(t, dir, [name], env);
    await check.said('renovando');
    return { dir, p: check };
  };

  test(`${name}: Ctrl-C waits for a token refresh and saves the new token`, async (t) => {
    const { dir, p } = await refreshing(t, 700);
    const { code, ms } = await p.stop();
    assert.equal(code, exitCode);
    assert.ok(ms < 2000, `took ${ms} ms`);
    assert.equal(savedToken(dir), 'new-refresh');
  });

  test(`${name}: a token refresh that never answers holds up Ctrl-C for about 3 s`, async (t) => {
    const { p } = await refreshing(t, 60_000);
    const { code, ms } = await p.stop();
    assert.equal(code, exitCode);
    assert.ok(ms > 2500 && ms < 4500, `took ${ms} ms`);
  });

  test(`${name}: a second Ctrl-C does not wait for the token refresh`, async (t) => {
    const { p } = await refreshing(t, 60_000);
    p.child.kill('SIGINT');
    await p.said('encerrando');
    const { code, ms } = await p.stop();
    assert.equal(code, exitCode);
    assert.ok(ms < 1000, `took ${ms} ms`);
  });
}
