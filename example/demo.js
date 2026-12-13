// Fake API + traffic generator. Run `npx netlens` in one terminal, `npm run demo` in another.
import http from 'node:http';
import { connect, setScreen } from '../src/client.js';

globalThis.WebSocket ??= (await import('ws')).WebSocket; // Node < 22 has no global WebSocket
connect({ name: 'demo app', port: Number(process.env.NETLENS_PORT) || undefined });

const api = http.createServer((req, res) => {
  const wait = req.url.startsWith('/reports') ? 1200 + Math.random() * 2500 : 30 + Math.random() * 250;
  setTimeout(() => {
    if (req.url.startsWith('/orders/boom')) return res.writeHead(500, { 'content-type': 'application/json' }).end('{"error":"db timeout"}');
    if (req.url.startsWith('/legacy')) return res.writeHead(404).end('Not found');
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ path: req.url, ok: true, items: [{ id: 1, name: 'Latte', price: 4.5 }, { id: 2, name: 'Mocha', price: 5 }], at: Date.now() }));
  }, wait);
}).listen(4010);

const base = 'http://127.0.0.1:4010';
const get = (p) => fetch(base + p).catch(() => {});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const scenes = [
  () => get('/me'),
  () => Promise.all([get('/feed?page=1'), get('/feed?page=1')]), // duplicate
  () => Promise.all([1, 2, 3, 4, 5, 6].map((i) => get(`/users/${i}/avatar`))), // N+1
  () => get('/reports/monthly'), // slow
  () => get('/orders/boom'), // 500
  () => get('/legacy/profile'), // 404
  () => fetch(base + '/cart', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer demo' }, body: JSON.stringify({ itemId: 2, qty: 1 }) }),
  () => fetch('http://127.0.0.1:1/offline').catch(() => {}), // network error
];
const screens = ['home', 'wallet', 'business/[id]', 'profile'];
for (;;) {
  setScreen(screens[Math.floor(Math.random() * screens.length)]);
  scenes[Math.floor(Math.random() * scenes.length)]();
  await sleep(400 + Math.random() * 1200);
}
