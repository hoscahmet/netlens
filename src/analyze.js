// Pure analysis over captured requests. Used by the browser UI; tested with node --test.

export const RULES = {
  dupWindowMs: 2000, // identical method+url+body started again within this window
  burstCount: 5, // same endpoint, different URLs, this many times…
  burstWindowMs: 1000, // …within this window → likely N+1
  slowMs: 1000,
  verySlowMs: 3000,
  largeBytes: 1_000_000,
};

const ID_SEG = /^(\d+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{24}|[0-9a-zA-Z_-]{20,})$/i;

export function parseUrl(url) {
  try {
    const u = new URL(url);
    return { host: u.host, path: u.pathname, query: u.search };
  } catch {
    return { host: '(relative)', path: url.split('?')[0], query: '' };
  }
}

/** /users/42/posts/abc…  →  /users/:id/posts/:id */
export const pattern = (path) => path.split('/').map((s) => (ID_SEG.test(s) ? ':id' : s)).join('/');

/**
 * @returns {{ flags: Map<string, string[]>, endpoints: object[], screens: object[], issues: object[], stats: object }}
 * flags per request id: error | aborted | client-error | server-error | slow | very-slow | duplicate | burst | large | insecure | pending
 */
export function analyze(requests, rules = RULES) {
  const list = [...requests].filter((r) => typeof r.url === 'string').sort((a, b) => a.start - b.start);
  const flags = new Map();
  const add = (r, f) => (flags.get(r.id) || flags.set(r.id, []).get(r.id)).push(f);
  const lastSame = new Map();
  const recentByEndpoint = new Map();
  const endpoints = new Map();
  const issues = [];
  let errors = 0, slow = 0, dups = 0, done = 0, totalMs = 0;
  const screens = new Map();

  for (const r of list) {
    flags.set(r.id, []);
    const { host, path } = parseUrl(r.url);
    const ep = `${r.method} ${host}${pattern(path)}`;
    r.endpoint = ep;

    if (r.duration == null) add(r, 'pending');
    // intentional (long-poll close, unmount): not a failure, and its duration is how long it was held open, not slowness
    else if (r.error && /abort|cancel/i.test(r.error)) add(r, 'aborted');
    else {
      done++;
      totalMs += r.duration;
      if (r.error) add(r, 'error');
      else if (r.status >= 500) add(r, 'server-error');
      else if (r.status >= 400) add(r, 'client-error');
      if (r.duration >= rules.verySlowMs) add(r, 'very-slow');
      else if (r.duration >= rules.slowMs) add(r, 'slow');
    }
    if (r.size >= rules.largeBytes) add(r, 'large');
    if (/^http:\/\//.test(r.url) && !/^http:\/\/(localhost|127\.|10\.|192\.168\.|\[::1\])/.test(r.url)) add(r, 'insecure');

    const key = `${r.method} ${r.url} ${r.reqBody ?? ''}`;
    const prev = lastSame.get(key);
    if (prev && r.start - prev.start <= rules.dupWindowMs) {
      add(r, 'duplicate');
      dups++;
    }
    lastSame.set(key, r);

    const recent = (recentByEndpoint.get(ep) || []).filter((x) => r.start - x.start <= rules.burstWindowMs);
    recent.push(r);
    recentByEndpoint.set(ep, recent);
    if (recent.length >= rules.burstCount && new Set(recent.map((x) => x.url)).size > 1) recent.forEach((x) => flags.get(x.id).includes('burst') || add(x, 'burst'));

    const f = flags.get(r.id);
    if (f.some((x) => x.endsWith('error'))) errors++;
    if (f.some((x) => x.includes('slow'))) slow++;

    const e = endpoints.get(ep) || { key: ep, method: r.method, host, path: pattern(path), count: 0, errors: 0, dups: 0, slow: 0, durations: [], lastStart: 0, ids: [] };
    e.count++;
    e.ids.push(r.id);
    e.lastStart = r.start;
    if (r.duration != null) e.durations.push(r.duration);
    endpoints.set(ep, e);

    const sc = r.screen || '(unknown)';
    const sx = screens.get(sc) || { screen: sc, count: 0, errors: 0, dups: 0, slow: 0, endpoints: {} };
    sx.count++;
    sx.endpoints[ep] = (sx.endpoints[ep] || 0) + 1;
    screens.set(sc, sx);
  }
  for (const r of list) {
    const f = flags.get(r.id), sx = screens.get(r.screen || '(unknown)');
    if (f.some((x) => x.endsWith('error'))) sx.errors++;
    if (f.includes('duplicate')) sx.dups++;
    if (f.some((x) => x.includes('slow'))) sx.slow++;
  }

  for (const e of endpoints.values()) {
    for (const id of e.ids) {
      const f = flags.get(id);
      if (f.some((x) => x.endsWith('error'))) e.errors++;
      if (f.includes('duplicate')) e.dups++;
      if (f.some((x) => x.includes('slow'))) e.slow++;
    }
    const d = [...e.durations].sort((a, b) => a - b);
    e.avg = d.length ? Math.round(d.reduce((a, b) => a + b, 0) / d.length) : null;
    e.p95 = d.length ? d[Math.min(d.length - 1, Math.floor(d.length * 0.95))] : null;
    e.health = e.errors ? 'bad' : e.dups || e.slow ? 'warn' : 'ok';
    const burst = e.ids.some((id) => flags.get(id).includes('burst'));
    if (e.errors) issues.push({ level: 'error', kind: 'errors', endpoint: e.key, text: `${e.errors}/${e.count} requests failed` });
    if (e.dups) issues.push({ level: 'warn', kind: 'duplicate', endpoint: e.key, text: `${e.dups} duplicate request${e.dups > 1 ? 's' : ''} (same URL + body within ${rules.dupWindowMs / 1000}s)` });
    if (burst) issues.push({ level: 'warn', kind: 'burst', endpoint: e.key, text: `${rules.burstCount}+ calls in ${rules.burstWindowMs / 1000}s with different ids — possible N+1, consider a batch endpoint` });
    if (e.slow) issues.push({ level: e.p95 >= rules.verySlowMs ? 'error' : 'warn', kind: 'slow', endpoint: e.key, text: `${e.slow} slow response${e.slow > 1 ? 's' : ''}, p95 ${e.p95} ms` });
  }
  const rank = { error: 0, warn: 1 };
  issues.sort((a, b) => rank[a.level] - rank[b.level]);

  return {
    flags,
    issues,
    endpoints: [...endpoints.values()].sort((a, b) => b.count - a.count),
    screens: [...screens.values()].sort((a, b) => b.count - a.count),
    stats: { total: list.length, errors, slow, dups, avg: done ? Math.round(totalMs / done) : 0, endpoints: endpoints.size },
  };
}
