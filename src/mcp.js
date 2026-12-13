// MCP server over stdio (newline-delimited JSON-RPC). Reads the running inspector's capture from /api/requests,
// so Claude (or any MCP client) can ask "what is slow / duplicated on the wallet screen?" without copy-pasting logs.
import { readFile } from 'node:fs/promises';
import { analyze, parseUrl } from './analyze.js';

const args = process.argv.slice(2);
const i = args.indexOf('--port');
const port = Number(i >= 0 ? args[i + 1] : process.env.NETLENS_PORT || 8098);
const base = `http://localhost:${port}`;
const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));

const SECRET = /^(authorization|cookie|set-cookie|x-api-key|x-auth-token|proxy-authorization)$/i;
const redact = (h = {}) => Object.fromEntries(Object.entries(h).map(([k, v]) => [k, SECRET.test(k) ? '[redacted]' : v]));
const clip = (s, n) => (typeof s === 'string' && s.length > n ? `${s.slice(0, n)}…[+${s.length - n} chars]` : s);

const filterProps = {
  host: { type: 'string', description: 'Only requests whose host contains this text, e.g. "api-test" or "googleapis"' },
  screen: { type: 'string', description: 'Only requests started on this screen (as reported by setScreen)' },
};
const TOOLS = [
  {
    name: 'netlens_summary',
    description: 'Overview of the app network traffic captured by netlens: totals, detected issues (duplicate requests, N+1 bursts, slow and failing endpoints), per-endpoint stats and which endpoints each screen calls. Start here.',
    inputSchema: { type: 'object', properties: filterProps },
  },
  {
    name: 'netlens_requests',
    description: 'List captured requests, newest first, without bodies. Each has an id for netlens_request.',
    inputSchema: {
      type: 'object',
      properties: {
        ...filterProps,
        filter: { type: 'string', enum: ['all', 'errors', 'slow', 'duplicate', 'burst', 'pending'], description: 'Only requests with this problem' },
        search: { type: 'string', description: 'Text to find in method, status or URL' },
        limit: { type: 'number', description: 'Max rows, default 50' },
      },
    },
  },
  {
    name: 'netlens_request',
    description: 'One request in full: headers (secrets redacted), request and response bodies (clipped), timing, flags.',
    inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
  },
];

async function load({ host, screen } = {}) {
  let all;
  try {
    all = await (await fetch(`${base}/api/requests`)).json();
  } catch {
    throw new Error(`netlens is not running at ${base}. Start it with \`npx netlens\` (same --port), then use the app.`);
  }
  const reqs = all.filter((r) => typeof r.url === 'string' && (!host || parseUrl(r.url).host.includes(host)) && (!screen || (r.screen || '(unknown)') === screen));
  return { reqs, a: analyze(reqs) };
}

const row = (r, a) => ({
  id: r.id, at: new Date(r.start).toISOString(), method: r.method, url: clip(r.url, 300), screen: r.screen,
  status: r.error || r.status, durationMs: r.duration, size: r.size, flags: a.flags.get(r.id),
});

const handlers = {
  async netlens_summary(p) {
    const { a } = await load(p);
    return {
      stats: a.stats,
      issues: a.issues,
      endpoints: a.endpoints.slice(0, 40).map(({ key, count, errors, dups, slow, avg, p95 }) => ({ endpoint: key, count, errors, dups, slow, avgMs: avg, p95Ms: p95 })),
      screens: a.screens,
    };
  },
  async netlens_requests({ filter = 'all', search, limit = 50, ...p }) {
    const { reqs, a } = await load(p);
    const q = search?.toLowerCase();
    return reqs
      .filter((r) => {
        const f = a.flags.get(r.id) || [];
        if (filter === 'errors' && !f.some((x) => x.endsWith('error'))) return false;
        if (filter === 'slow' && !f.some((x) => x.includes('slow'))) return false;
        if (['duplicate', 'burst', 'pending'].includes(filter) && !f.includes(filter)) return false;
        return !q || `${r.method} ${r.status ?? ''} ${r.url}`.toLowerCase().includes(q);
      })
      .sort((x, y) => y.start - x.start)
      .slice(0, Math.min(Number(limit) || 50, 500))
      .map((r) => row(r, a));
  },
  async netlens_request({ id }) {
    const { reqs, a } = await load();
    const r = reqs.find((x) => x.id === id);
    if (!r) throw new Error(`No request with id ${id}. Ids come from netlens_requests.`);
    return { ...row(r, a), url: r.url, ttfbMs: r.ttfb, kind: r.kind, app: r.app, reqHeaders: redact(r.reqHeaders), resHeaders: redact(r.resHeaders), reqBody: clip(r.reqBody, 20_000), resBody: clip(r.resBody, 20_000) };
  },
};

const out = (msg) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n');

async function handle(msg) {
  const { id, method, params } = msg;
  if (id === undefined) return; // notifications (initialized, cancelled) need no answer
  if (method === 'initialize') {
    return out({ id, result: { protocolVersion: params?.protocolVersion || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'netlens', version } } });
  }
  if (method === 'ping') return out({ id, result: {} });
  if (method === 'tools/list') return out({ id, result: { tools: TOOLS } });
  if (method === 'tools/call') {
    const fn = handlers[params?.name];
    if (!fn) return out({ id, error: { code: -32602, message: `Unknown tool ${params?.name}` } });
    try {
      const data = await fn(params.arguments || {});
      return out({ id, result: { content: [{ type: 'text', text: JSON.stringify(data, null, 1) }] } });
    } catch (e) {
      return out({ id, result: { isError: true, content: [{ type: 'text', text: e.message }] } });
    }
  }
  out({ id, error: { code: -32601, message: `Method not found: ${method}` } });
}

let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buf += chunk;
  let n;
  while ((n = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, n).trim();
    buf = buf.slice(n + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch { out({ id: null, error: { code: -32700, message: 'Parse error' } }); continue; }
    handle(msg);
  }
});
