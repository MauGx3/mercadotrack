/**
 * The watchlist numbers must not change when the queries behind them do. Each
 * item is compared with a plain JS computation over its raw rows.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const dir = mkdtempSync(join(tmpdir(), 'mt-stats-'));
const ROOT = fileURLToPath(new URL('..', import.meta.url));
process.env.MT_DB = join(dir, 'stats.db');

const { db, addItem, addSnapshot, history, lastSnapshot, listItems, medianPrice, statsFor } =
  await import('../lib/db.mjs');

test.after(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

// Seeded, so a failure can be reproduced.
let seed = 20261225;
const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
const pick = (list) => list[Math.floor(rnd() * list.length)];

const newItem = (title) => addItem({ title }).item.id;
const at = (n) => new Date(Date.UTC(2026, 0, 1) + n * 3600e3).toISOString();

/** Raw rows in insertion order, read without any ORDER BY the app relies on. */
const rawRows = (itemId) =>
  db
    .prepare('SELECT * FROM snapshots NOT INDEXED')
    .all()
    .filter((r) => r.item_id === itemId)
    .sort((a, b) => a.id - b.id);

function reference(rows) {
  let last = null;
  for (const r of rows) if (!last || r.ts >= last.ts) last = r;

  const valid = rows.filter((r) => r.price != null && r.price > 0);
  const prices = valid.map((r) => r.price).sort((a, b) => a - b);
  const ts = valid.map((r) => r.ts).sort();
  const mid = Math.floor(prices.length / 2);
  return {
    last,
    n: prices.length,
    min: prices[0] ?? null,
    max: prices.at(-1) ?? null,
    sum: prices.reduce((a, b) => a + b, 0),
    firstTs: ts[0] ?? null,
    lastTs: ts.at(-1) ?? null,
    median: !prices.length
      ? null
      : prices.length % 2
        ? prices[mid]
        : (prices[mid - 1] + prices[mid]) / 2,
  };
}

// Fuzzed items: tied and out-of-order timestamps, NULL / 0 / negative prices.
db.exec('BEGIN');
for (let i = 0; i < 120; i++) {
  const id = newItem(`fuzz ${i}`);
  const count = i < 8 ? i : Math.floor(rnd() * 60);
  for (let k = 0; k < count; k++) {
    const price = pick([null, 0, -5, 10, 10, 99.9, ...Array(8).fill(Math.round(rnd() * 5e5) / 100)]);
    addSnapshot(id, {
      ts: at(Math.floor(rnd() * 25)),
      price,
      listPrice: price == null ? null : price + 10,
      available: rnd() < 0.8,
      freeShipping: pick([null, true, false]),
    });
  }
}
const nullLast = newItem('last row has no price');
addSnapshot(nullLast, { ts: at(1), price: 50 });
addSnapshot(nullLast, { ts: at(2), price: null });
newItem('no snapshots');
db.exec('COMMIT');

test('db functions match a plain JS computation', () => {
  const parities = new Set();
  for (const { id } of listItems()) {
    const want = reference(rawRows(id));
    const stats = statsFor(id);
    parities.add(want.n % 2);

    assert.deepEqual(lastSnapshot(id), want.last, `last of item ${id}`);
    assert.deepEqual(lastSnapshot(id), history(id).at(-1) ?? null, `history end of item ${id}`);
    assert.equal(medianPrice(id), want.median, `median of item ${id}`);
    assert.equal(medianPrice(id, stats.n), want.median, `median of item ${id}, count given`);
    assert.equal(stats.n, want.n);
    assert.equal(stats.min, want.min);
    assert.equal(stats.max, want.max);
    assert.equal(stats.first_ts, want.firstTs);
    assert.equal(stats.last_ts, want.lastTs);
  }
  assert.equal(parities.size, 2, 'both odd and even counts were covered');
});

test('on equal timestamps the row stored last wins', () => {
  const id = newItem('tie');
  for (const price of [30, 10, 20]) addSnapshot(id, { ts: at(5), price });
  addSnapshot(id, { ts: at(4), price: 40 });
  assert.equal(lastSnapshot(id).price, 20);
  assert.equal(history(id).at(-1).price, 20);
});

/** Run `fn` and return the statements it prepared, with the rows each returned. */
function record(fn) {
  const seen = [];
  const prepare = db.prepare;
  db.prepare = (sql) => {
    const stmt = prepare.call(db, sql);
    const run = (method) => (...args) => {
      const result = stmt[method](...args);
      seen.push({ sql, args, rows: [result ?? []].flat().length });
      return result;
    };
    return { get: run('get'), all: run('all') };
  };
  try {
    fn();
  } finally {
    delete db.prepare;
  }
  return seen.map((s) => ({
    ...s,
    plan: db.prepare(`EXPLAIN QUERY PLAN ${s.sql}`).all(...s.args).map((r) => r.detail).join('; '),
  }));
}

test('stats come from the indexes, without loading the history', () => {
  const id = newItem('long');
  for (let k = 0; k < 100; k++) addSnapshot(id, { ts: at(k), price: 100 + k });

  const [stats] = record(() => statsFor(id));
  const [median] = record(() => medianPrice(id, 100));
  const [last] = record(() => lastSnapshot(id));

  assert.match(stats.plan, /COVERING INDEX idx_snap_item_price/);
  assert.match(median.plan, /COVERING INDEX idx_snap_item_price/);
  assert.match(last.plan, /INDEX idx_snap_item_ts/);
  assert.equal(median.rows, 2);
  assert.equal(last.rows, 1);
  for (const { plan } of [median, last]) assert.doesNotMatch(plan, /TEMP B-TREE/);
});

async function freePort() {
  const probe = createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address();
  probe.close();
  await once(probe, 'close');
  return port;
}

// Loaded into the server: any query that returns more snapshot rows than the
// median needs throws, so a request that reads an item's history answers 500.
const NO_HISTORY = `data:text/javascript,${encodeURIComponent(`
  import { StatementSync } from 'node:sqlite';
  const all = StatementSync.prototype.all;
  StatementSync.prototype.all = function (...args) {
    const rows = all.apply(this, args);
    if (rows.length > 2 && 'price' in rows[0]) throw new Error('snapshot history loaded');
    return rows;
  };`)}`;

test('GET /api/items returns the reference numbers without loading the history', async (t) => {
  const port = await freePort();
  // MT_POLL_MINUTES=0 keeps the scheduler, and so the network, out of the test.
  const child = spawn(process.execPath, ['--no-warnings', '--import', NO_HISTORY, 'server.mjs'], {
    cwd: ROOT,
    env: { ...process.env, MT_PORT: String(port), MT_POLL_MINUTES: '0' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  t.after(() => child.kill('SIGKILL'));
  await once(child.stdout, 'data');

  const res = await fetch(`http://127.0.0.1:${port}/api/items`);
  const { items, error } = await res.json();
  assert.equal(res.status, 200, error);
  assert.deepEqual(items.map((i) => i.id), listItems().map((i) => i.id));

  for (const item of items) {
    const want = reference(rawRows(item.id));
    const current = want.last?.price ?? null;
    assert.equal(item.currentPrice, current);
    assert.equal(item.listPrice, want.last?.list_price ?? null);
    assert.equal(item.available, want.last ? want.last.available === 1 : null);
    assert.equal(item.freeShipping, want.last?.free_shipping === 1);
    assert.equal(item.lastChecked, want.last?.ts ?? null);

    const { avg, ...stats } = item.stats;
    assert.deepEqual(stats, {
      n: want.n,
      min: want.min,
      max: want.max,
      median: want.median,
      firstTs: want.firstTs,
      lastTs: want.lastTs,
      score:
        current && want.median
          ? Math.max(-100, Math.min(100, ((want.median - current) / want.median) * 100))
          : null,
    });
    // SQLite sums with error compensation, plain JS does not.
    if (want.n) assert.ok(Math.abs(avg - want.sum / want.n) < 1e-9 * avg);
    else assert.equal(avg, null);
  }
});

test('two processes can open an old database while a third is writing', async () => {
  const path = join(dir, 'old.db');
  db.exec(`VACUUM INTO '${path}'`);
  const old = new DatabaseSync(path);
  old.exec('PRAGMA journal_mode = WAL; DROP INDEX idx_snap_item_price; BEGIN IMMEDIATE');

  const script = `
    import { db, listItems, medianPrice } from ${JSON.stringify(new URL('../lib/db.mjs', import.meta.url).href)};
    const index = db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'idx_snap_item_price'").get();
    console.log(JSON.stringify([Boolean(index), listItems().map((i) => medianPrice(i.id))]));`;
  const open = () =>
    promisify(execFile)(
      process.execPath,
      ['--no-warnings', '--input-type=module', '-e', script],
      { env: { ...process.env, MT_DB: path } }
    );

  const opening = Promise.all([open(), open()]);
  // Hold the write lock well past process start-up, so both really wait for it.
  setTimeout(() => {
    old.exec('COMMIT');
    old.close();
  }, 1000);

  const want = [true, listItems().map((i) => medianPrice(i.id))];
  for (const { stdout } of await opening) assert.deepEqual(JSON.parse(stdout), want);
});
