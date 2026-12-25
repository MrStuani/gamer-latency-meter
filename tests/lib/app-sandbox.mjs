/* Medidor de Latência — app num DOM falso, um sandbox novo por chamada.
   Mesmo DOM e mesmo codificador de pacotes de tests/app.smoke.mjs, mas sem
   estado compartilhado: cada teste começa do zero. Não é um teste (fica fora
   do glob tests/*.mjs). */

import vm from "node:vm";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const src = (f) => readFileSync(join(root, f), "utf8");

/* CRC16-CCITT-FALSE e COBS, como firmware-rp2350/proto.c. */
export const crc16 = (b) => {
  let c = 0xffff;
  for (const x of b) { c ^= x << 8; for (let i = 0; i < 8; i++) c = c & 0x8000 ? ((c << 1) ^ 0x1021) & 0xffff : (c << 1) & 0xffff; }
  return c;
};
export const cobs = (s) => {
  const out = [0]; let ci = 0, code = 1;
  s.forEach((x, i) => {
    if (x === 0) { out[ci] = code; code = 1; ci = out.length; out.push(0); }
    else { out.push(x); if (++code === 0xff && i + 1 < s.length) { out[ci] = code; code = 1; ci = out.length; out.push(0); } }
  });
  out[ci] = code;
  return out;
};
export const packet = (kind, payload) => {
  const raw = [2, kind, payload.length & 0xff, payload.length >> 8, ...payload];
  const c = crc16(raw);
  return Uint8Array.from([...cobs([...raw, c & 0xff, c >> 8]), 0]);
};
export const textPkt = (s) => packet(2, [...Buffer.from(s, "utf8")]);
/* sess = byte f[3] (número da sessão; o firmware v2.0.x manda sempre 0). */
export const frame = (type, mode, seq, lat, sess = 0) => {
  const b = new Uint8Array(20);
  b[0] = type; b[1] = mode; b[2] = 0; b[3] = sess;
  const dv = new DataView(b.buffer);
  dv.setUint32(4, seq, true); dv.setUint32(8, 0xffffff00, true);
  dv.setUint32(12, 0xfffffe00, true); dv.setUint32(16, lat, true);
  return packet(1, [...b]);
};
/* Vários frames num só bloco, como uma leitura grande da serial. */
export const frames = (list) => {
  const parts = list.map((a) => frame(...a));
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};

/* IndexedDB falso, em memória, com o pouco que o app usa (open, createObjectStore,
   transaction, put, delete, clear, getAll, getAllKeys). `shared` é o "disco": passe o mesmo para
   dois apps e o segundo encontra o que o primeiro gravou (recarregar a página). */
export function fakeIndexedDB(shared = new Map()) {
  const later = (f) => setTimeout(f, 0);
  return {
    shared,
    open() {
      const req = {};
      later(() => {
        const db = {
          objectStoreNames: { contains: (n) => shared.has(n) },
          createObjectStore(n) { shared.set(n, new Map()); return {}; },
          transaction(n) {
            const st = shared.get(n);
            const tx = { oncomplete: null, onerror: null, onabort: null, error: null };
            /* ordem das chaves do IndexedDB: números antes de textos */
            const order = ([a], [b]) => (typeof a === typeof b ? (a < b ? -1 : a > b ? 1 : 0) : typeof a === "number" ? -1 : 1);
            const list = (pick) => {
              const r = {};
              later(() => { r.result = [...st.entries()].sort(order).map(pick); r.onsuccess && r.onsuccess({ target: r }); });
              return r;
            };
            tx.objectStore = () => ({
              put(v, k) { st.set(k, structuredClone(v)); return {}; },
              clear() { st.clear(); return {}; },
              delete(k) { st.delete(k); return {}; },
              getAll() { return list(([, v]) => structuredClone(v)); },
              getAllKeys() { return list(([k]) => k); }
            });
            setTimeout(() => tx.oncomplete && tx.oncomplete(), 1);
            return tx;
          },
          close() {}
        };
        req.result = db;
        if (!shared.has("sessions") && req.onupgradeneeded) req.onupgradeneeded({ target: req });
        req.onsuccess && req.onsuccess({ target: req });
      });
      return req;
    }
  };
}

export function createApp(opts = {}) {
  const downloads = [];
  const cache = new Map();
  const VALUES = {
    "cfg-mode": "c", "cfg-t0pull": "up", "cfg-edge": "f",
    "cfg-holdoff": "200", "cfg-timeout": "100000", "cfg-rest": "5", "cfg-quiet": "5"
  };
  const ctx2d = new Proxy({}, { get: () => () => {}, set: () => true });
  const el = (id) => ({
    id, textContent: "", value: "", disabled: false, innerHTML: "", className: "",
    dataset: {}, style: {}, children: [], width: 920, height: 320,
    classList: {
      _s: new Set(),
      add(...a) { a.forEach((x) => this._s.add(x)); },
      remove(...a) { a.forEach((x) => this._s.delete(x)); },
      toggle(c, f) { f ? this._s.add(c) : this._s.delete(c); },
      contains(c) { return this._s.has(c); }
    },
    addEventListener() {}, appendChild(c) { this.children.push(c); },
    prepend(c) { c.parent = this; this.children.unshift(c); },
    removeChild() {}, click() {}, getContext: () => ctx2d, setAttribute() {}, removeAttribute() {},
    remove() { if (this.parent) this.parent.children.splice(this.parent.children.indexOf(this), 1); },
    get firstChild() { return this.children[0]; },
    get lastChild() { return this.children[this.children.length - 1]; }
  });
  const document = {
    readyState: "complete",
    documentElement: { dataset: {}, lang: "en" },
    getElementById(id) {
      if (!cache.has(id)) cache.set(id, el(id));
      if (VALUES[id] !== undefined) cache.get(id).value = VALUES[id];
      return cache.get(id);
    },
    querySelectorAll: () => [],
    createElement: (t) => el(t),
    addEventListener() {}
  };
  const store = new Map();
  const timers = [];
  const sandbox = {
    console, document, setTimeout, clearTimeout, clearInterval,
    /* os setInterval do app (redraw, STAT automático) não seguram o processo */
    setInterval: (...a) => { const t = setInterval(...a); t.unref?.(); timers.push(t); return t; },
    TextEncoder, TextDecoder, DataView, Blob, CustomEvent,
    navigator: { language: "pt-BR", serial: {} },
    localStorage: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)) },
    getComputedStyle: () => ({ getPropertyValue: () => "#000" }),
    URL: { createObjectURL: (b) => { downloads.push(b); return "blob:stub/" + downloads.length; }, revokeObjectURL() {} },
    window: { addEventListener() {}, dispatchEvent() {} }
  };
  if (opts.indexedDB) sandbox.indexedDB = opts.indexedDB;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  const SCRIPTS = [...src("index.html").matchAll(/<script src="([^"]+)"><\/script>/g)].map((m) => m[1]);
  for (const f of SCRIPTS) vm.runInContext(src(f), sandbox, { filename: f });

  const get = (expr) => vm.runInContext(expr, sandbox);
  const sent = [];
  sandbox.__sentPush = (b) => sent.push(new TextDecoder().decode(b).trim());
  get("writer = { write: async (b) => __sentPush(b) }; port = {}; replyTimeoutMs = 50;");

  const tick = async (n = 3) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };
  const pump = (bytes) => get("pump")(bytes);
  const feed = (s) => pump(textPkt(s));
  const click = (id) => cache.get(id).onclick();
  const logs = () => cache.get("event-log").children.map((li) => ({ cls: li.className, text: String(li.textContent) }));
  const setValue = (id, v) => { VALUES[id] = v; };
  const confAck = () => "#ACK CONF " + get("confLine()").slice(5);

  /* START completo: CONF -> ACK -> START -> ACK. ackStart permite "#ACK START <n>". */
  const startOk = async (ackStart = "#ACK START") => {
    const q = click("btn-start");
    await tick(); feed(confAck());
    await tick(); feed(ackStart);
    await q;
  };
  const report = () => {
    const out = get("Report.build")(get("reportContext()"));
    return { ...out, j: JSON.parse(out.json) };
  };
  const dispose = () => timers.forEach((t) => clearInterval(t));

  return { sandbox, get, sent, tick, pump, feed, click, logs, setValue, confAck, startOk, report,
           cache, downloads, dispose };
}

/* Contador de casos no estilo dos outros testes. */
export function checker() {
  let pass = 0, fail = 0;
  const ok = (name, cond, got) => {
    if (cond) { pass++; return; }
    fail++;
    console.error("FAIL " + name + (got === undefined ? "" : "\n      " + JSON.stringify(got)));
  };
  const done = () => {
    console.log((fail ? "FALHOU " : "ok ") + pass + " passed, " + fail + " failed");
    process.exit(fail ? 1 : 0);
  };
  return { ok, done };
}
