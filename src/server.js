// netlens server: apps push request events over WebSocket, the browser UI gets them live.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { exec } from 'node:child_process';
import { networkInterfaces } from 'node:os';
import { WebSocketServer } from 'ws';

const args = process.argv.slice(2);
const flag = (n) => args.indexOf(n);
const port = Number(flag('--port') >= 0 ? args[flag('--port') + 1] : process.env.NETLENS_PORT || 8098);
const MAX = 5000; // shortcut: keeps the latest 5000 requests in memory, raise if you need longer sessions
const lan = flag('--lan') >= 0;

// Captured traffic holds auth tokens, so only this computer may connect (simulators and emulators count),
// unless --lan lets real phones in. Host and Origin checks stop other websites open in your browser.
const LOCAL_NAMES = new Set(['localhost', '127.0.0.1', '::1', '10.0.2.2', '10.0.3.2']); // + Android emulator / Genymotion host aliases
const ownIps = () => new Set(Object.values(networkInterfaces()).flat().map((i) => i?.address).filter(Boolean));
const isLocal = (name) => LOCAL_NAMES.has(name) || ownIps().has(name);
const hostOf = (value) => {
  try { return new URL(value.includes('://') ? value : `http://${value}`).hostname.replace(/^\[|\]$/g, ''); } catch { return ''; }
};
const okHost = (req) => isLocal(hostOf(req.headers.host || ''));

const root = new URL('..', import.meta.url);
const files = { '/': ['ui/index.html', 'text/html'], '/analyze.js': ['src/analyze.js', 'text/javascript'] };

const server = http.createServer(async (req, res) => {
  // DNS rebinding: a site whose domain resolves to 127.0.0.1 still sends its own name as Host
  if (!okHost(req)) return res.writeHead(403).end('netlens: unexpected Host header');
  // Read by `netlens mcp` (and anything else that wants the raw capture)
  if (req.url.split('?')[0] === '/api/requests') {
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    return res.end(JSON.stringify([...requests.values()]));
  }
  const f = files[req.url.split('?')[0]];
  if (!f) return res.writeHead(404).end();
  res.writeHead(200, { 'content-type': f[1] + '; charset=utf-8', 'cache-control': 'no-store' });
  res.end(await readFile(new URL(f[0], root)));
});

const requests = new Map();
const apps = new Map(); // ws -> name
const uis = new Set();
const broadcast = (msg) => {
  const s = JSON.stringify(msg);
  for (const ui of uis) ui.readyState === 1 && ui.send(s);
};
const appList = () => [...apps.values()];

const verifyClient = ({ req, origin }) => {
  if (!okHost(req)) return false;
  // The UI only from netlens's own page; apps from native code (no Origin) or a local dev server
  if (new URL(req.url, 'http://x').searchParams.get('role') !== 'app') return origin === `http://${req.headers.host}`;
  return !origin || isLocal(hostOf(origin));
};

// ws re-emits the http server's errors (e.g. EADDRINUSE); server.on('error') below reports them
new WebSocketServer({ server, verifyClient, maxPayload: 8 * 1024 * 1024 }).on('error', () => {}).on('connection', (ws, req) => {
  const q = new URL(req.url, 'http://x').searchParams;
  if (q.get('role') === 'app') {
    apps.set(ws, q.get('name') || 'app');
    broadcast({ type: 'apps', data: appList() });
    ws.on('message', (raw) => {
      let msg;
      try { msg = JSON.parse(raw); } catch { return; }
      if ((msg.type !== 'req' && msg.type !== 'res') || typeof msg.data?.id !== 'string') return;
      const id = `${apps.get(ws)}:${msg.data.id}`;
      // A response whose request went to an earlier server run (app reconnected mid-flight) has no url: drop it
      if (msg.type === 'res' && !requests.has(id)) return;
      if (msg.type === 'req' && typeof msg.data.url !== 'string') return;
      const r = Object.assign(requests.get(id) || { app: apps.get(ws) }, msg.data, { id });
      requests.set(id, r);
      if (requests.size > MAX) requests.delete(requests.keys().next().value);
      broadcast({ type: 'upsert', data: r });
    });
    ws.on('close', () => {
      apps.delete(ws);
      broadcast({ type: 'apps', data: appList() });
    });
  } else {
    uis.add(ws);
    ws.send(JSON.stringify({ type: 'init', data: { requests: [...requests.values()], apps: appList() } }));
    ws.on('message', (raw) => {
      if (String(raw) === 'clear') {
        requests.clear();
        broadcast({ type: 'init', data: { requests: [], apps: appList() } });
      }
    });
    ws.on('close', () => uis.delete(ws));
  }
});

server.on('connection', (socket) => {
  if (!lan && !isLocal(socket.remoteAddress?.replace(/^::ffff:/, ''))) socket.destroy();
});

server.listen(port, () => {
  const ips = Object.values(networkInterfaces()).flat().filter((i) => i?.family === 'IPv4' && !i.internal).map((i) => i.address);
  const url = `http://localhost:${port}`;
  console.log(`\n  \x1b[1m\x1b[35mnetlens\x1b[0m  UI → \x1b[36m${url}\x1b[0m`);
  if (lan) console.log(`  \x1b[33m--lan: any device on this network can connect and read captured traffic (incl. tokens).\x1b[0m\n  phones connect to ws://${ips[0] || '<this-ip>'}:${port}\n`);
  else console.log(`  only this computer can connect (simulators, emulators). Real phone on Wi-Fi: netlens --lan\n`);
  if (flag('--no-open') < 0) {
    const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'start ""' : 'xdg-open';
    exec(`${cmd} ${url}`);
  }
});
server.on('error', (e) => {
  console.error(e.code === 'EADDRINUSE' ? `Port ${port} is busy. Try: netlens --port 8099` : e);
  process.exit(1);
});
