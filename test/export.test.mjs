import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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

function checkExport(path, args, status, stdout, stderr) {
  const result = runNode(path, ['bin/export.mjs', ...args]);
  assert.equal(result.status, status, result.stderr || result.stdout || result.signal);
  assert.equal(result.stdout, stdout);
  assert.equal(result.stderr, stderr);
}

test('prints only JSON', (t) => {
  const path = fixture(t, `
    ${insertItem}
    ${insertOtherItem}
    UPDATE items SET title = 'privado' WHERE id = 7;
    INSERT INTO snapshots (id, item_id, ts, price, list_price, available, free_shipping, rating, reviews, source)
    VALUES (11, 7, '2026-12-01T12:00:00.000Z', 129.9, NULL, 1, 0, NULL, NULL, 'demo'),
           (14, 8, '2026-12-01T12:00:00.000Z', 29.9, NULL, 1, 0, NULL, NULL, 'demo');
  `);
  const expected = '{"item":{"id":7,"currency":"BRL"},"snapshots":[' +
    '{"id":11,"ts":"2026-12-01T12:00:00.000Z","price":129.9,"list_price":null,' +
    '"available":1,"free_shipping":0,"rating":null,"reviews":null,"source":"demo"}]}\n';

  checkExport(path, ['7'], 0, expected, '');
  const emptyPath = fixture(t, insertItem);
  checkExport(emptyPath, ['7'], 0, '{"item":{"id":7,"currency":"BRL"},"snapshots":[]}\n', '');
});

test('rejects invalid ids', (t) => {
  const path = fixture(t);
  const usage = 'Uso: node --no-warnings bin/export.mjs ID\n';

  for (const args of [[], ['7', '8'], ['0'], ['-1'], ['07'], ['7.5'], ['7x'], ['9007199254740992']]) {
    checkExport(path, args, 2, '', usage);
    assert.equal(existsSync(path), false);
  }
});

test('reports unknown item', (t) => {
  const path = fixture(t, insertItem);

  checkExport(path, ['8'], 1, '', 'Item não encontrado. Confira o ID na lista.\n');
});

test('reports storage failure', (t) => {
  const path = fixture(t);
  const error = 'Não foi possível exportar o histórico. Verifique o banco e MT_DB.\n';

  checkExport(path, ['7'], 1, '', error);
  assert.equal(existsSync(path), false);

  writeFileSync(path, 'broken');
  checkExport(path, ['7'], 1, '', error);
  assert.equal(readFileSync(path, 'utf8'), 'broken');
});

test('refuses Node versions that ignore readOnly', (t) => {
  const path = fixture(t);
  const refusal = 'Use Node.js 22.12 ou superior (23.2 ou superior na linha 23) para exportar.\n';
  const failure = 'Não foi possível exportar o histórico. Verifique o banco e MT_DB.\n';

  for (const [version, stderr] of [
    ['22.5.0', refusal],
    ['22.11.0', refusal],
    ['22.12.0', failure],
    ['23.1.0', refusal],
    ['23.2.0', failure],
    ['24.0.0', failure],
  ]) {
    const preload = `Object.defineProperty(process, 'versions', {
      value: { ...process.versions, node: '${version}' },
    });`;
    const result = runNode(path, [
      '--import', `data:text/javascript,${encodeURIComponent(preload)}`, 'bin/export.mjs', '7',
    ]);
    assert.equal(result.status, 1, version);
    assert.equal(result.stderr, stderr, version);
    assert.equal(existsSync(path), false, version);
  }
});
