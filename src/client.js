// App-side interceptor. Runs in React Native, Expo, browsers and Node 18+.
// Patches XMLHttpRequest and fetch, streams every request to the netlens server over WebSocket.

const g = globalThis;
let started = false;
let screen;

/** Tags every request started from now on with this screen/route name (e.g. from expo-router's segments). */
export function setScreen(name) {
  screen = name == null ? undefined : String(name);
}

/**
 * @param {{ host?: string, port?: number, name?: string, maxBodySize?: number, ignore?: (string|RegExp)[] }} [opts]
 * @returns {() => void} stop: restores the original fetch / XMLHttpRequest
 */
export function connect(opts = {}) {
  if (started) return () => {};
  started = true;
  const host = opts.host || 'localhost';
  const port = opts.port || 8098;
  const maxBody = opts.maxBodySize ?? 200_000;
  const ignore = opts.ignore || [];
  const name = opts.name || detectName();

  // --- transport: buffered, auto-reconnecting WebSocket ---
  let ws = null;
  let queue = [];
  let stopped = false;
  const send = (msg) => {
    if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg));
    else if (queue.length < 2000) queue.push(msg); // shortcut: drops events past 2000 while the server is down
  };
  const open = () => {
    if (stopped || typeof g.WebSocket !== 'function') return;
    try {
      ws = new g.WebSocket(`ws://${host}:${port}/?role=app&name=${encodeURIComponent(name)}`);
    } catch {
      return setTimeout(open, 2000);
    }
    ws.onopen = () => {
      const q = queue;
      queue = [];
      q.forEach(send);
    };
    ws.onclose = () => !stopped && setTimeout(open, 2000);
    ws.onerror = () => {};
  };
  open();

  const skip = (url) =>
    url.includes(`:${port}/`) && url.includes(host) ||
    ignore.some((p) => (typeof p === 'string' ? url.includes(p) : p.test(url)));
  let seq = 0;
  const newId = () => `${Date.now().toString(36)}-${(seq++).toString(36)}`;
  const clip = (s) => (typeof s === 'string' && s.length > maxBody ? s.slice(0, maxBody) + `\n…[truncated ${s.length - maxBody} chars]` : s);

  const restore = [];

  // --- XMLHttpRequest (React Native's fetch is built on it) ---
  const XHR = g.XMLHttpRequest;
  if (XHR) {
    const P = XHR.prototype;
    const { open: oOpen, send: oSend, setRequestHeader: oSet } = P;
    P.open = function (method, url, ...rest) {
      this.__nl = { method: String(method).toUpperCase(), url: String(url), headers: {} };
      return oOpen.call(this, method, url, ...rest);
    };
    P.setRequestHeader = function (k, v) {
      if (this.__nl) this.__nl.headers[k] = v;
      return oSet.call(this, k, v);
    };
    P.send = function (body) {
      const m = this.__nl;
      if (!m || skip(m.url)) return oSend.call(this, body);
      const id = newId();
      const t0 = Date.now();
      let ttfb, fail;
      send({ type: 'req', data: { id, kind: 'xhr', method: m.method, url: m.url, reqHeaders: m.headers, reqBody: clip(bodyText(body)), start: t0, screen } });
      this.addEventListener('readystatechange', () => { if (this.readyState === 2 && ttfb == null) ttfb = Date.now() - t0; });
      this.addEventListener('error', () => (fail = 'Network error'));
      this.addEventListener('timeout', () => (fail = 'Timeout'));
      this.addEventListener('abort', () => (fail = 'Aborted'));
      this.addEventListener('loadend', () => {
        const duration = Date.now() - t0;
        if (fail || this.status === 0) return send({ type: 'res', data: { id, error: fail || 'Network error', duration, ttfb } });
        const resHeaders = parseHeaders(this.getAllResponseHeaders());
        readXhrBody(this, resHeaders).then((resBody) =>
          send({ type: 'res', data: { id, status: this.status, resHeaders, resBody: clip(resBody), size: sizeOf(resHeaders, resBody), duration, ttfb } }),
        );
      });
      return oSend.call(this, body);
    };
    restore.push(() => Object.assign(P, { open: oOpen, send: oSend, setRequestHeader: oSet }));
  }

  // --- fetch, unless it is the XHR-based polyfill (React Native) which is already covered ---
  const oFetch = g.fetch;
  if (typeof oFetch === 'function' && !oFetch.polyfill) {
    g.fetch = async function (input, init = {}) {
      const isReq = typeof input === 'object' && input && 'url' in input;
      const url = String(isReq ? input.url : input);
      if (skip(url)) return oFetch.call(this, input, init);
      const id = newId();
      const t0 = Date.now();
      const method = String(init.method || (isReq && input.method) || 'GET').toUpperCase();
      const reqHeaders = headersObj(init.headers || (isReq && input.headers));
      send({ type: 'req', data: { id, kind: 'fetch', method, url, reqHeaders, reqBody: clip(bodyText(init.body)), start: t0, screen } });
      try {
        const res = await oFetch.call(this, input, init);
        const ttfb = Date.now() - t0;
        const resHeaders = headersObj(res.headers);
        const done = (resBody) =>
          send({ type: 'res', data: { id, status: res.status, resHeaders, resBody: clip(resBody), size: sizeOf(resHeaders, resBody), duration: Date.now() - t0, ttfb } });
        if (isText(resHeaders)) res.clone().text().then(done, () => done(undefined));
        else done(`[${resHeaders['content-type'] || 'binary'}]`);
        return res;
      } catch (e) {
        send({ type: 'res', data: { id, error: e?.name === 'AbortError' ? 'Aborted' : String(e?.message || e), duration: Date.now() - t0 } });
        throw e;
      }
    };
    restore.push(() => (g.fetch = oFetch));
  }

  return () => {
    stopped = true;
    restore.forEach((f) => f());
    ws?.close();
    started = false;
  };
}

function detectName() {
  if (g.navigator?.product === 'ReactNative') return 'React Native app';
  if (g.process?.versions?.node) return `node ${g.process.argv?.[1]?.split('/').pop() || ''}`.trim();
  return g.location?.host || 'app';
}

function bodyText(b) {
  if (b == null) return undefined;
  if (typeof b === 'string') return b;
  if (typeof URLSearchParams !== 'undefined' && b instanceof URLSearchParams) return b.toString();
  if (typeof FormData !== 'undefined' && b instanceof FormData) {
    // RN FormData has getParts(), the web one is iterable
    try {
      const parts = b.getParts ? b.getParts().map((p) => [p.fieldName, p.string ?? `[file ${p.name || p.uri || ''}]`]) : [...b.entries()].map(([k, v]) => [k, typeof v === 'string' ? v : `[file ${v.name || ''}]`]);
      return 'FormData\n' + parts.map(([k, v]) => `${k}: ${v}`).join('\n');
    } catch {
      return '[FormData]';
    }
  }
  return `[${b.constructor?.name || typeof b}]`;
}

function headersObj(h) {
  const out = {};
  if (!h) return out;
  if (typeof h.forEach === 'function' && !Array.isArray(h)) h.forEach((v, k) => (out[k.toLowerCase()] = v));
  else for (const [k, v] of Array.isArray(h) ? h : Object.entries(h)) out[k.toLowerCase()] = String(v);
  return out;
}

function parseHeaders(raw) {
  const out = {};
  for (const line of (raw || '').trim().split(/[\r\n]+/)) {
    const i = line.indexOf(':');
    if (i > 0) out[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
  }
  return out;
}

const isText = (h) => /json|text|xml|javascript|graphql|x-www-form-urlencoded/i.test(h['content-type'] || 'text');

function readXhrBody(xhr, headers) {
  if (!isText(headers)) return Promise.resolve(`[${headers['content-type'] || 'binary'}]`);
  const r = xhr.response;
  if (xhr.responseType === '' || xhr.responseType === 'text') return Promise.resolve(xhr.responseText);
  if (xhr.responseType === 'json') return Promise.resolve(JSON.stringify(r));
  // RN's fetch polyfill asks for a Blob
  if (typeof Blob !== 'undefined' && r instanceof Blob && typeof FileReader !== 'undefined') {
    return new Promise((ok) => {
      const fr = new FileReader();
      fr.onload = () => ok(fr.result);
      fr.onerror = () => ok(undefined);
      try { fr.readAsText(r); } catch { ok(undefined); }
    });
  }
  return Promise.resolve(r == null ? undefined : `[${xhr.responseType}]`);
}

function sizeOf(h, body) {
  const n = Number(h['content-length']);
  return Number.isFinite(n) && n > 0 ? n : typeof body === 'string' ? body.length : undefined;
}

export default { connect, setScreen };
