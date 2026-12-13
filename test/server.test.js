import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import { WebSocket } from 'ws';

const port = 8197;
let proc;
before(async () => {
  proc = spawn(process.execPath, ['bin/netlens.js', '--no-open', '--port', String(port)], { cwd: new URL('..', import.meta.url) });
  await new Promise((ok) => proc.stdout.on('data', ok));
});
after(() => proc.kill());

const get = (path, host) => new Promise((ok, fail) => http.get({ port, path, headers: { host } }, (res) => { res.resume(); ok(res.statusCode); }).on('error', fail));
// Resolves 'open' or the HTTP status the upgrade was refused with
const ws = (role, origin) => new Promise((ok) => {
  const w = new WebSocket(`ws://localhost:${port}/?role=${role}`, origin ? { origin } : {});
  w.on('open', () => { w.close(); ok('open'); });
  w.on('unexpected-response', (_, res) => ok(res.statusCode));
  w.on('error', () => {});
});

test('serves its own page, refuses foreign Host headers (DNS rebinding)', async () => {
  assert.equal(await get('/', `localhost:${port}`), 200);
  assert.equal(await get('/api/requests', `127.0.0.1:${port}`), 200);
  assert.equal(await get('/api/requests', 'evil.example'), 403);
});

test('UI socket only from netlens own page', async () => {
  assert.equal(await ws('ui', `http://localhost:${port}`), 'open');
  assert.equal(await ws('ui', 'https://evil.example'), 401);
  assert.equal(await ws('ui'), 401);
});

test('app socket from native code or a local dev server, not other sites', async () => {
  assert.equal(await ws('app'), 'open');
  assert.equal(await ws('app', 'http://localhost:3000'), 'open');
  assert.equal(await ws('app', 'https://evil.example'), 401);
});

test('oversized messages close the socket', async () => {
  const w = new WebSocket(`ws://localhost:${port}/?role=app`);
  await new Promise((ok) => w.on('open', ok));
  const code = await new Promise((ok) => { w.on('close', ok); w.send('x'.repeat(9 * 1024 * 1024)); });
  assert.equal(code, 1009);
});
