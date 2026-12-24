import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const repoRoot = fileURLToPath(new URL('../', import.meta.url));
let directory;
let port;
let server;

async function freePort() {
  const probe = createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port: free } = probe.address();
  probe.close();
  await once(probe, 'close');
  return free;
}

/** Plain node:http, because fetch() controls the Sec-Fetch-* headers itself. */
function status(path, headers = {}, method = 'GET') {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, method, headers, agent: false }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    req.on('error', reject);
    req.end();
  });
}

before(async () => {
  directory = mkdtempSync(join(tmpdir(), 'mercadotrack-guard-'));
  const configPath = join(directory, 'config.json');
  writeFileSync(configPath, JSON.stringify({ pollMinutes: 0 }));
  port = await freePort();
  server = spawn(process.execPath, ['--no-warnings', 'server.mjs'], {
    cwd: repoRoot,
    env: {
      ...process.env,
      MT_DB: join(directory, 'test.db'),
      MT_CONFIG: configPath,
      MT_PORT: String(port),
    },
    stdio: 'ignore',
  });
  for (let attempt = 0; attempt < 100; attempt++) {
    assert.equal(server.exitCode, null, 'server exited before listening');
    if (await status('/').catch(() => null)) return;
    await new Promise((done) => setTimeout(done, 100));
  }
  assert.fail('server did not start');
});

after(async () => {
  if (server && server.exitCode === null && server.signalCode === null) {
    server.kill('SIGKILL');
    await once(server, 'exit');
  }
  if (directory) rmSync(directory, { recursive: true, force: true });
});

test('the API rejects cross-site requests, reads included', async () => {
  const headers = { 'Sec-Fetch-Site': 'cross-site' };
  assert.equal(await status('/api/status', headers), 403);
  assert.equal(await status('/api/status', headers, 'HEAD'), 403);
  // An empty query answers without scraping if the guard ever lets it through.
  assert.equal(await status('/api/search?q=', headers), 403);
  assert.equal(await status('/api/alerts/seen', headers, 'POST'), 403);
});

test('the API accepts its own pages, typed URLs and clients without the header', async () => {
  assert.equal(await status('/api/status'), 200);
  for (const site of ['same-origin', 'same-site', 'none']) {
    assert.equal(await status('/api/status', { 'Sec-Fetch-Site': site }), 200, site);
  }
});

test('a link from another site can still open the UI', async () => {
  assert.equal(await status('/', { 'Sec-Fetch-Site': 'cross-site' }), 200);
});
