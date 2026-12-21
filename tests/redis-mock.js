"use strict";
/* In-memory stand-in for the Upstash REST API, installed as global.fetch.
   Implements only the Redis commands the codebase uses. No network. */

function install() {
  const kv = new Map(); // key -> {type, value, expireAt}
  const now = () => Date.now();
  function get(key) {
    const e = kv.get(key);
    if (!e) return null;
    if (e.expireAt && e.expireAt <= now()) { kv.delete(key); return null; }
    return e;
  }
  function ensure(key, type, init) {
    let e = get(key);
    if (!e) { e = { type, value: init(), expireAt: null }; kv.set(key, e); }
    if (e.type !== type) throw new Error("WRONGTYPE " + key);
    return e;
  }
  const zsorted = (e) => [...e.value.entries()].sort((a, b) => a[1] - b[1] || (a[0] < b[0] ? -1 : 1)).map((x) => x[0]);
  const range = (arr, start, stop) => {
    const n = arr.length; let s = Number(start), t = Number(stop);
    if (s < 0) s += n; if (t < 0) t += n;
    return arr.slice(Math.max(0, s), t + 1);
  };
  const H = {
    get: ([k]) => { const e = get(k); return e ? e.value : null; },
    set: ([k, v, ...opts]) => {
      const up = opts.map((o) => String(o).toUpperCase());
      if (up.includes("NX") && get(k)) return null;
      const exIdx = up.indexOf("EX");
      kv.set(k, { type: "string", value: String(v), expireAt: exIdx !== -1 ? now() + Number(opts[exIdx + 1]) * 1000 : null });
      return "OK";
    },
    del: (ks) => ks.reduce((n, k) => n + (kv.delete(k) ? 1 : 0), 0),
    exists: (ks) => ks.filter((k) => get(k)).length,
    expire: ([k, s]) => { const e = get(k); if (!e) return 0; e.expireAt = now() + Number(s) * 1000; return 1; },
    incr: ([k]) => { const e = get(k); const v = (e ? Number(e.value) : 0) + 1; kv.set(k, { type: "string", value: String(v), expireAt: e ? e.expireAt : null }); return v; },
    incrby: ([k, n]) => { const e = get(k); const v = (e ? Number(e.value) : 0) + Number(n); kv.set(k, { type: "string", value: String(v), expireAt: e ? e.expireAt : null }); return v; },
    sadd: ([k, ...m]) => { const e = ensure(k, "set", () => new Set()); let n = 0; m.forEach((x) => { if (!e.value.has(x)) { e.value.add(x); n++; } }); return n; },
    srem: ([k, ...m]) => { const e = get(k); if (!e) return 0; let n = 0; m.forEach((x) => { if (e.value.delete(x)) n++; }); return n; },
    smembers: ([k]) => { const e = get(k); return e ? [...e.value] : []; },
    scard: ([k]) => { const e = get(k); return e ? e.value.size : 0; },
    zadd: ([k, score, m]) => { const e = ensure(k, "zset", () => new Map()); const had = e.value.has(m); e.value.set(m, Number(score)); return had ? 0 : 1; },
    zrem: ([k, m]) => { const e = get(k); return e && e.value.delete(m) ? 1 : 0; },
    zcard: ([k]) => { const e = get(k); return e ? e.value.size : 0; },
    zcount: ([k, min, max]) => { const e = get(k); if (!e) return 0; const lo = min === "-inf" ? -Infinity : Number(min); const hi = max === "+inf" ? Infinity : Number(max); return [...e.value.values()].filter((s) => s >= lo && s <= hi).length; },
    zrange: ([k, a, b]) => { const e = get(k); return e ? range(zsorted(e), a, b) : []; },
    zrangebyscore: ([k, min, max]) => {
      const e = get(k); if (!e) return [];
      const bound = (v, lo) => { if (v === "-inf") return [-Infinity, false]; if (v === "+inf") return [Infinity, false]; const ex = String(v)[0] === "("; return [Number(ex ? String(v).slice(1) : v), ex]; };
      const [lo, loEx] = bound(min); const [hi, hiEx] = bound(max);
      return zsorted(e).filter((m) => { const s = e.value.get(m); return (loEx ? s > lo : s >= lo) && (hiEx ? s < hi : s <= hi); });
    },
    zrevrange: ([k, a, b]) => { const e = get(k); return e ? range(zsorted(e).reverse(), a, b) : []; },
    lpush: ([k, ...v]) => { const e = ensure(k, "list", () => []); v.forEach((x) => e.value.unshift(x)); return e.value.length; },
    ltrim: ([k, a, b]) => { const e = get(k); if (e) e.value = range(e.value, a, b); return "OK"; },
    lrange: ([k, a, b]) => { const e = get(k); return e ? range(e.value, a, b) : []; },
  };
  const calls = [];
  global.fetch = async (url, opts) => {
    const parts = JSON.parse(opts.body);
    const name = parts[0].toLowerCase();
    calls.push(parts);
    if (!H[name]) throw new Error("mock: unsupported command " + name);
    const result = H[name](parts.slice(1));
    return { ok: true, status: 200, json: async () => ({ result }), text: async () => "" };
  };
  process.env.VERCEL_ENV = "preview";
  process.env.DATA_MARTIN_GROW_KV_REST_API_URL = "https://mock-preview.upstash.io";
  process.env.DATA_MARTIN_GROW_KV_REST_API_TOKEN = "mock";
  return { kv, calls, reset: () => { kv.clear(); calls.length = 0; } };
}

// Minimal req/res pair for calling a Vercel-style handler directly.
function call(handler, { method = "GET", query = {}, body, cookie } = {}) {
  return new Promise((resolve) => {
    const res = {
      statusCode: 200, headers: {},
      setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
      status(c) { this.statusCode = c; return this; },
      json(d) { resolve({ status: this.statusCode, data: d, headers: this.headers }); return this; },
      send(d) { resolve({ status: this.statusCode, data: d, headers: this.headers }); return this; },
    };
    const req = { method, query, body, headers: cookie ? { cookie } : {}, socket: { remoteAddress: "127.0.0.1" } };
    Promise.resolve(handler(req, res)).catch((e) => resolve({ status: 500, error: e }));
  });
}

module.exports = { install, call };
