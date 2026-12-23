import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const repoRoot = fileURLToPath(new URL('../', import.meta.url));
const item = { id: 7, currency: 'BRL' };
const emptyHistory = { item, snapshots: [] };
const sample = {
  id: 11,
  ts: '2026-12-01T12:00:00.000Z',
  price: 129.9,
  list_price: null,
  available: 1,
  free_shipping: 0,
  rating: null,
  reviews: null,
  source: 'demo',
};
const insertItem = `
  INSERT INTO items (id, title, active, created_at)
  VALUES (7, 'Fone', 0, '2026-11-01T00:00:00.000Z');
`;
const insertOtherItem = `
  INSERT INTO items (id, title, created_at)
  VALUES (8, 'Fone', '2026-11-01T00:00:00.000Z');
`;

function runNode(path, args) {
  const result = spawnSync(process.execPath, ['--no-warnings', ...args], {
    cwd: repoRoot,
    env: { ...process.env, MT_DB: path },
    encoding: 'utf8',
  });
  assert.ifError(result.error);
  return result;
}

function runScript(path, script) {
  const result = runNode(path, ['--input-type=module', '--eval', script]);
  assert.equal(result.status, 0, result.stderr || result.stdout || result.signal);
}

function fixture(t, sql) {
  const directory = mkdtempSync(join(tmpdir(), 'mercadotrack-export-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, 'test.db');

  if (sql !== undefined) {
    runScript(path, `
      const { db } = await import('./lib/db.mjs');
      db.exec(${JSON.stringify(sql)});
      db.close();
    `);
  }

  return path;
}

function checkReader(path, assertions) {
  runScript(path, `
    import assert from 'node:assert/strict';
    import { readHistory } from './lib/export-history.mjs';
    ${assertions}
  `);
}

test('preserves observations', (t) => {
  const path = fixture(t, `
    ${insertItem}
    ${insertOtherItem}
    INSERT INTO snapshots (id, item_id, ts, price, list_price, available, free_shipping, rating, reviews, source)
    VALUES (12, 7, '2026-12-01T12:00:00.000Z', 129.9, NULL, 1, 0, NULL, NULL, 'demo'),
           (11, 7, '2026-12-01T12:00:00.000Z', 129.9, NULL, 1, 0, NULL, NULL, 'demo'),
           (13, 7, '2026-11-30T12:00:00.000Z', NULL, NULL, 0, NULL, NULL, NULL, 'demo'),
           (14, 8, '2026-12-01T12:00:00.000Z', 129.9, NULL, 1, 0, NULL, NULL, 'demo');
  `);
  const expected = {
    item,
    snapshots: [
      { ...sample, id: 13, ts: '2026-11-30T12:00:00.000Z', price: null, available: 0, free_shipping: null },
      sample,
      { ...sample, id: 12 },
    ],
  };

  checkReader(path, `assert.deepEqual(readHistory(7), ${JSON.stringify(expected)});`);
});

test('distinguishes empty history', (t) => {
  const path = fixture(t, insertItem);

  checkReader(path, `
    assert.deepEqual(readHistory(7), ${JSON.stringify(emptyHistory)});
    assert.equal(readHistory(8), null);
  `);
});

test('refuses missing database', (t) => {
  const path = fixture(t);

  checkReader(path, `
    assert.throws(() => readHistory(7), {
      code: 'ERR_SQLITE_ERROR',
      message: /unable to open database file/i,
    });
  `);
  assert.equal(existsSync(path), false);
});
