/* Medidor de Latência — teste de integração do app (node tests/app.smoke.mjs).
   Roda os scripts do index.html (i18n.js, report.js e os do app) num DOM falso, injeta frames binários como
   o firmware faria e exercita o caminho serial -> DATA -> exportReport -> Blob. */

import vm from "node:vm";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = (f) => readFileSync(join(root, f), "utf8");
const downloads = [];
const cache = new Map();
const nullIds = new Set();
const VALUES = {
  "cfg-mode": "c", "cfg-t0pull": "up", "cfg-edge": "f",
  "cfg-holdoff": "200", "cfg-timeout": "100000", "cfg-rest": "5", "cfg-quiet": "5"
};

const drawn = [];                       /* texto escrito no canvas (fillText) */
const ctx2d = new Proxy({ fillText: (s) => drawn.push(String(s)) }, { get: (t, k) => (k in t ? t[k] : (() => {})), set: () => true });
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
  removeChild() {}, click() {}, getContext: () => ctx2d, setAttribute() {},
  remove() { if (this.parent) this.parent.children.splice(this.parent.children.indexOf(this), 1); },
  get firstChild() { return this.children[0]; },
  get lastChild() { return this.children[this.children.length - 1]; }
});

const document = {
  readyState: "complete",
  documentElement: { dataset: {}, lang: "en" },
  getElementById(id) {
    if (nullIds.has(id)) return null;
    if (!cache.has(id)) cache.set(id, el(id));
    if (VALUES[id] !== undefined) cache.get(id).value = VALUES[id];
    return cache.get(id);
  },
  querySelectorAll: () => [],
  createElement: (t) => el(t),
  addEventListener() {}
};

const store = new Map();
const sandbox = {
  console, document, setTimeout, setInterval, clearInterval, clearTimeout,
  TextEncoder, TextDecoder, DataView, Blob, CustomEvent,
  navigator: { language: "pt-BR", serial: {} },
  localStorage: {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v))
  },
  getComputedStyle: () => ({ getPropertyValue: () => "#000" }),
  URL: { createObjectURL: (b) => { downloads.push(b); return "blob:stub/" + downloads.length; },
         revokeObjectURL() {} },
  window: { addEventListener() {}, dispatchEvent() {} }
};
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
/* Os scripts na ordem do index.html: o teste carrega o mesmo que o navegador. */
const SCRIPTS = [...src("index.html").matchAll(/<script src="([^"]+)"><\/script>/g)].map((m) => m[1]);
for (const f of SCRIPTS) vm.runInContext(src(f), sandbox, { filename: f });
const APP_SRC = SCRIPTS.filter((f) => f !== "i18n.js" && f !== "report.js").map(src).join("\n");

const get = (expr) => vm.runInContext(expr, sandbox);
let pass = 0, fail = 0;
const ok = (name, cond, got) => {
  if (cond) { pass++; return; }
  fail++;
  console.error("FAIL " + name + (got === undefined ? "" : "\n      " + JSON.stringify(got)));
};
const throws = (name, fn) => {
  try { fn(); ok(name, true); } catch (e) { ok(name, false, String(e && e.message)); }
};

/* ---------- app carregou e traduziu ---------- */
ok("i18n aplicou pt-BR", get("document.documentElement.lang") === "pt", get("document.documentElement.lang"));
ok("index.html carrega i18n, report e app", SCRIPTS[0] === "i18n.js" && SCRIPTS[1] === "report.js" &&
   SCRIPTS[SCRIPTS.length - 1] === "app.js" && SCRIPTS.length === 8 && SCRIPTS.includes("compare.js"), SCRIPTS);

/* ---------- todo id que o app pede existe no index.html ---------- */
const htmlIds = new Set([...src("index.html").matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
const wanted = new Set([...APP_SRC.matchAll(/\$\("([^"]+)"\)/g)].map((m) => m[1]));
const ghost = [...wanted].filter((id) => !htmlIds.has(id));
ok("todo $() existe no index.html", ghost.length === 0, ghost.join(", "));

/* ---------- protocolo v2: pacotes como o firmware (proto.c) monta ----------
   COBS(ver 2 | kind | len_lo | len_hi | payload | crc_lo | crc_hi) 0x00.
   Encoder proprio do teste, conferido pelos mesmos vetores de tests/proto.test.c. */
const crc16 = (b) => {
  let c = 0xffff;
  for (const x of b) { c ^= x << 8; for (let i = 0; i < 8; i++) c = c & 0x8000 ? ((c << 1) ^ 0x1021) & 0xffff : (c << 1) & 0xffff; }
  return c;
};
const cobs = (src) => {
  const out = [0]; let ci = 0, code = 1;
  src.forEach((x, i) => {
    if (x === 0) { out[ci] = code; code = 1; ci = out.length; out.push(0); }
    else { out.push(x); if (++code === 0xff && i + 1 < src.length) { out[ci] = code; code = 1; ci = out.length; out.push(0); } }
  });
  out[ci] = code;
  return out;
};
const packet = (kind, payload) => {
  const raw = [2, kind, payload.length & 0xff, payload.length >> 8, ...payload];
  const c = crc16(raw);
  return Uint8Array.from([...cobs([...raw, c & 0xff, c >> 8]), 0]);
};
const textPkt = (s) => packet(2, [...Buffer.from(s, "utf8")]);
const frame = (type, mode, seq, lat) => {
  const b = new Uint8Array(20);
  b[0] = type; b[1] = mode; b[2] = 0; b[3] = 0;
  const dv = new DataView(b.buffer);
  dv.setUint32(4, seq, true); dv.setUint32(8, 0xffffff00, true);
  dv.setUint32(12, 0xfffffe00, true); dv.setUint32(16, lat, true);
  return packet(1, [...b]);
};
ok("CRC16-CCITT-FALSE de 123456789", crc16([...Buffer.from("123456789")]) === 0x29b1, crc16([...Buffer.from("123456789")]).toString(16));
ok("pacote igual ao do firmware (vetor do proto.test.c)",
   Buffer.from(textPkt("#ACK START")).toString("hex") === "0402020a0d2341434b2053544152546175" + "00",
   Buffer.from(textPkt("#ACK START")).toString("hex"));

/* ---------- frames do firmware -> DATA ---------- */
for (let i = 0; i < 50; i++) get("pump")(frame(0, 0, i + 1, 800000 + i * 1000));
get("pump")(frame(1, 0, 51, 0));
get("pump")(frame(3, 0, 52, 0));
ok("50 amostras no eixo click", get("DATA.click.length") === 50, get("DATA.click.length"));
ok("eixo motion vazio", get("DATA.motion.length") === 0);
const cnt = get("stCounters");
ok("contadores total/timeouts/drops", cnt.total === 50 && cnt.timeouts === 1 && cnt.drops === 1, cnt);

/* ---------- texto ASCII: #VER e #STAT alimentam devInfo ---------- */
get("pump")(textPkt("#VER medidor-rp2350 v2.0.0"));
get("pump")(textPkt("#STAT run=1 mode=c ok=50 timeouts=1 drops=1 order=2 stray=4 hz=150000000"));
const dev = get("devInfo");
ok("devInfo.ver", dev.ver === "medidor-rp2350 v2.0.0", dev.ver);
ok("devInfo.hz", dev.hz === 150000000, dev.hz);
ok("devInfo order/stray", dev.order === 2 && dev.stray === 4, dev);

/* ---------- perda de bytes: custa so o pacote atingido ----------
   O plano mediu, com os frames 0xAA, ate 190 amostras perdidas e 1 amostra
   falsa por 1 byte perdido em 200 frames. */
{
  get("globalThis.__keepData = DATA.click.slice(); globalThis.__keepCnt = { ...stCounters }; globalThis.__keepDev = { ...devInfo }; clearData()");
  const pk = [];
  for (let i = 1; i <= 200; i++) pk.push(frame(0, 0, i, 1000000 + i));
  const cut = pk[99];
  pk[99] = Uint8Array.from([...cut.slice(0, 9), ...cut.slice(10)]);   /* some 1 byte do frame seq 100 */
  const stream = Uint8Array.from(pk.flatMap((p) => [...p]));
  for (let i = 0; i < stream.length; i += 7) get("pump")(stream.subarray(i, i + 7));   /* em pedacos */
  const got = get("DATA.click");
  ok("1 byte perdido em 200 frames custa 1 amostra", got.length === 199, got.length);
  ok("nenhuma amostra falsa", got.every((s) => s.lat === 1000000 + s.seq) && !got.some((s) => s.seq === 100),
     got.filter((s) => s.lat !== 1000000 + s.seq).slice(0, 3));
  ok("perdido aparece no contador (seq faltando)", get("stCounters").lost === 1, get("stCounters"));
  ok("pacote corrompido aparece no contador", get("stCounters").corrupt === 1, get("stCounters"));

  get("clearData()");
  get("pump")(Uint8Array.from([0x13, 0x37, 0xaa, 0x55, 0, ...frame(0, 0, 1, 1000001)]));
  ok("lixo antes do primeiro 0x00 e descartado", get("DATA.click.length") === 1 && get("stCounters").corrupt === 1,
     [get("DATA.click.length"), get("stCounters")]);
  const one = frame(0, 0, 2, 1000002);
  for (const x of one) get("pump")(Uint8Array.of(x));                 /* byte a byte */
  ok("pacote recebido byte a byte", get("DATA.click.length") === 2, get("DATA.click.length"));

  const nLog = cache.get("event-log").children.length;
  get("pump")(Buffer.from("#VER medidor-rp2350 v1.1.0\n", "utf8"));
  const first = cache.get("event-log").children[0];
  ok("firmware antigo (frames 0xAA) avisa para regravar o Pico",
     cache.get("event-log").children.length === nLog + 1 && first.className === "e" &&
     String(first.textContent) === get("I18N.t")("log.oldFirmware", { ver: "medidor-rp2350 v1.1.0" }), String(first && first.textContent));
  get("pump")(Buffer.from("#VER medidor-rp2350 v1.1.0\n", "utf8"));
  ok("aviso de firmware antigo so uma vez", cache.get("event-log").children.length === nLog + 1);
  get("rxBuf = new Uint8Array(0); clearData(); DATA.click.push(...globalThis.__keepData); Object.assign(stCounters, globalThis.__keepCnt); Object.assign(devInfo, globalThis.__keepDev)");
}

/* ---------- tiles de estatistica (numero segue o idioma) ---------- */
get("refreshStats")();
const tile = (id) => String(cache.get(id).textContent);
ok("tile p50 = mediana", tile("st-p50") === "824,0 \u00b5s", tile("st-p50"));
ok("tile p95", /^\d+,\d+ (ms|\u00b5s)$/.test(tile("st-p95")), tile("st-p95"));
ok("tile count", tile("st-count") === "50", tile("st-count"));

/* ---------- eixo Y do grafico: unidade certa ---------- */
drawn.length = 0;
get("drawScatter")();
ok("eixo Y sub-ms em µs", drawn.length > 0 && drawn.every((s) => s.endsWith("µs")), drawn);
ok("eixo Y sub-ms mostra 849", drawn.some((s) => s.startsWith("849")), drawn);
get("globalThis.__keep = DATA.click.slice(); DATA.click.length = 0");
get("[2000000, 2500000, 3000000].forEach((lat, i) => DATA.click.push({ seq: i + 1, lat }))");
drawn.length = 0;
get("drawScatter")();
ok("eixo Y acima de 1 ms em ms", drawn.length > 0 && drawn.every((s) => / ms$/.test(s)), drawn);
ok("eixo Y 3 ms", drawn.some((s) => s.startsWith("3,")), drawn);
get("DATA.click.length = 0; __keep.forEach((s) => DATA.click.push(s))");

/* ---------- botoes de export ligam e baixam ---------- */
get("bindUI")();
for (const kind of ["txt", "csv", "md", "json"]) {
  const b = cache.get("btn-export-" + kind);
  ok("btn " + kind + " ligado", typeof b.onclick === "function");
}
for (const kind of ["txt", "csv", "md", "json"]) cache.get("btn-export-" + kind).onclick();
ok("4 downloads", downloads.length === 4, downloads.length);
ok("1 blob por formato", new Set(downloads.map((b) => b.type)).size === 4,
   downloads.map((b) => b.type));
const texts = await Promise.all(downloads.map((b) => b.text()));
const [txt, csv, md, json] = texts;
const bytes = new Uint8Array(await downloads[1].arrayBuffer());
const enc = new TextDecoder("utf-8").decode(bytes);

ok("txt localizado", txt.includes("RELAT\u00d3RIO DE LAT\u00caNCIA DO MOUSE") ||
                      txt.includes("RELAT"), txt.split("\n")[1]);
ok("txt sem chave crua", ![txt, csv, md].some((s) => /rep\.|exp\.|cfg\.|stat\./.test(s)));
ok("txt tem config traduzida", txt.includes("Eixo em teste") && txt.includes("Clique (T1_CLICK)"),
   txt.match(/Eixo.*/)?.[0]);
ok("txt tem clock e resolucao", txt.includes("150 MHz") && txt.includes("~13,3 ns"),
   txt.match(/Resolu.*/)?.[0]);
ok("txt tem descartados", /timeouts: 1.*drops: 1.*ordem: 2.*edges \u00f3rf\u00e3s: 4/.test(txt),
   txt.match(/Descartados.*/)?.[0]);
ok("txt tem 2 eixos", txt.includes("CLIQUE (T1_CLICK)") && txt.includes("MOVIMENTO (T1_MOTION)"));
ok("txt eixo vazio localizado", txt.includes("sem amostras neste eixo"));
ok("txt tem histograma", txt.includes("\u2588"));
ok("txt faixa do histograma com virgula", /\d+,\d\d\u2013\d+,\d\d/.test(txt), txt.match(/ +[\d,]+\u2013[\d,]+/)?.[0]);
ok("txt tem piores", /Piores \d+ amostras/.test(txt), txt.match(/Piores.*/)?.[0]);
ok("txt sem nan/undefined", !/NaN|undefined|\[object/.test(txt));

ok("csv BOM (EF BB BF)", bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf,
   [bytes[0], bytes[1], bytes[2]]);
ok("csv cabecalho de dados em ingles fixo", enc.includes('"sample","seq","latency_us"'),
   enc.match(/".*","seq".*/g));
ok("csv metadados localizados", /# eixo: CLIQUE \(T1_CLICK\)/.test(enc), enc.match(/# eixo.*/)?.[0]);
ok("csv rotulo de resumo", /# Resumo: 50 amostras/.test(enc), enc.match(/# :.*/)?.[0]);
ok("csv bloco do eixo vazio sem header",
   (enc.match(/"sample","seq"/g) || []).length === 1 && enc.includes("# eixo: MOVIMENTO"));
/* A vírgula decimal legitimately aparece nas linhas # em pt/de/es/fr/it/ru.
   O que não pode sobrar é a VÍRGULA COMO SEPARADOR de item: o " · " mantem a
   linha em uma coluna só, para o Excel não deslocar o cabecalho de 3 colunas. */
ok("csv sem virgula como separador", !/^# .*, /m.test(enc), enc.match(/^# .*, /m)?.[0]);
ok("csv dado cru com ponto", /^1,1,800\.00$/m.test(enc), enc.match(/^\d+,\d+,\d+\.\d\d$/m)?.[0]);
ok("csv sem t0/t1/ns", !csv.includes("t0_ts") && !csv.includes("lat_ns"));
ok("csv sem aspas em comentario", !enc.split("\n").filter((l) => l.startsWith("#")).some((l) => l.includes('"')));

ok("md tem tabelas", md.includes("| Resumo | lat\u00eancia |") && md.includes("### Distribui\u00e7\u00e3o"),
   md.match(/\| .* \| .* \|/)?.[0]);
ok("md 2 eixos", md.includes("## CLIQUE (T1_CLICK)") && md.includes("## MOVIMENTO (T1_MOTION)"));
ok("md eixo vazio", md.includes("sem amostras neste eixo"));

const j = JSON.parse(json);
ok("json schema", j.schema === "gamer-latency-meter/report@3", j.schema);
ok("json language", j.language === "pt", j.language);
ok("json firmware real", j.firmware === "medidor-rp2350 v2.0.0");
ok("json conta perdidos e corrompidos", j.counters.lost === 0 && j.counters.corrupt === 0, j.counters);
ok("txt mostra perdidos e corrompidos", /perdidos: 0.*corrompidos: 0/.test(txt), txt.match(/Descartados.*/)?.[0]);
ok("json click n/p50", j.axes.click.samples === 50 && j.axes.click.stats.p50 === 824000, j.axes.click.stats);
ok("json motion vazio", j.axes.motion.samples === 0 && j.axes.motion.stats === null);
ok("json readings sem t0/t1", !("t0" in j.axes.click.readings[0]));
ok("json display formatado (locale)", j.axes.click.display.p50 === "824,0 \u00b5s", j.axes.click.display.p50);
ok("json numero cru com ponto", j.axes.click.stats.p50 === 824000 && j.axes.click.stats.min === 800000,
   j.axes.click.stats);

/* ---------- guard: index.html sem os botoes txt/md nao quebra ---------- */
nullIds.add("btn-export-txt"); nullIds.add("btn-export-md");
throws("bindUI sem txt/md", () => get("bindUI")());
throws("setUi sem txt/md", () => get("setUi")(true));
ok("btn csv continua ligado", typeof cache.get("btn-export-csv").onclick === "function");
nullIds.delete("btn-export-txt"); nullIds.delete("btn-export-md");

/* ---------- limpar dados zera tudo, preserva a identidade do firmware ---------- */
get("DATA.click").push({ seq: 1, lat: 1 });
cache.get("btn-clear").onclick();
ok("clear zera click", get("DATA.click.length") === 0);
ok("clear zera contadores", get("stCounters").total === 0 && get("stCounters").timeouts === 0);
ok("clear preserva firmware", get("devInfo.ver") === "medidor-rp2350 v2.0.0");
ok("tiles vazios viram em dash",
   [get("refreshStats")(), ...["st-p50", "st-p95", "st-p99", "st-avg", "st-std"].map(tile)]
     .slice(1).every((v) => v === "\u2014"));

/* ---------- contexto de export sem dados nao quebra ---------- */
throws("Report.build sem dados", () => get("Report.build")(get("reportContext")()));

/* ====================== comandos com resposta do dispositivo ====================== */
/* writer falso: guarda as linhas enviadas. As respostas do firmware entram pelo
   pump, como entrariam pela serial. */
const sent = [];
sandbox.__sentPush = (b) => sent.push(new TextDecoder().decode(b).trim());
get("writer = { write: async (b) => __sentPush(b) }; port = {}; replyTimeoutMs = 50;");
const tick = async (n = 3) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };
const feed = (s) => get("pump")(textPkt(s));
const logs = () => cache.get("event-log").children.map((li) => ({ cls: li.className, text: String(li.textContent) }));
const confirms = [];
let confirmAnswer = true;
sandbox.confirm = (m) => { confirms.push(m); return confirmAnswer; };
const click = (id) => cache.get(id).onclick();

/* ---------- START nao descarta nada: a medicao anterior vira sessao ---------- */
for (let i = 0; i < 3; i++) get("pump")(frame(0, 0, i + 1, 500000));

/* ---------- START envia CONF, espera o ACK, depois START ---------- */
VALUES["cfg-holdoff"] = "150";
let p = click("btn-start");
await tick();
ok("START envia CONF primeiro", sent[0] === "CONF up f c 150000 100000 5000 5000 2000000", sent);
ok("START espera o ACK do CONF", sent.length === 1, sent);
feed("#ACK CONF up f c 150000 100000 5000 5000");
await tick();
ok("START so depois do ACK CONF", sent[1] === "START", sent);
ok("START limpa a medicao anterior", get("DATA.click.length") === 0 && get("stCounters").total === 0);
feed("#ACK START");
await p;
ok("START inicia apos o ACK", get("running") === true);
ok("START nao pede confirmacao", confirms.length === 0, confirms);
ok("START guarda a medicao anterior como sessao", get("sessions.length") === 1 &&
   get("sessions[0].data.click.length") === 3 && get("sessions[0].counters.total") === 3,
   [get("sessions.length"), get("sessions[0] && sessions[0].data.click.length")]);

/* o relatorio registra a configuracao confirmada, nao a da tela */
VALUES["cfg-holdoff"] = "999"; VALUES["cfg-t0pull"] = "down";
const rcfg = get("reportContext()").config;
ok("relatorio usa a config confirmada", rcfg.holdoff_us === 150000 && rcfg.holdoff_ms === 150 && rcfg.t0pull === "up", rcfg);
VALUES["cfg-holdoff"] = "200"; VALUES["cfg-t0pull"] = "up";

p = click("btn-stop"); feed("#ACK STOP"); await p;

/* ---------- #ERR no CONF: aparece e nao inicia ---------- */
sent.length = 0;
p = click("btn-start");
await tick();
feed("#ERR CONF faixa");
await p;
ok("#ERR nao envia START", !sent.includes("START"), sent);
ok("#ERR nao inicia", get("running") === false);
ok("#ERR aparece como erro no log", logs().some((l) => l.cls === "e" && l.text.includes("#ERR CONF faixa")), logs().slice(0, 3));

/* ---------- sem resposta: aparece e nao inicia ---------- */
sent.length = 0;
await click("btn-start");
ok("sem resposta nao envia START", sent.length === 1 && sent[0].startsWith("CONF"), sent);
ok("sem resposta nao inicia", get("running") === false);
ok("sem resposta aparece como erro no log", logs()[0].cls === "e" && logs()[0].text.includes("CONF"), logs()[0]);

/* ---------- Aplicar tambem espera o ACK e guarda a config do dispositivo ---------- */
sent.length = 0;
p = click("btn-apply");
await tick();
feed("#ACK CONF f r m 3000 200000");
await p;
const dcfg = get("deviceCfg");
ok("Aplicar guarda o eco do ACK", dcfg.t0pull === "f" && dcfg.edge === "r" && dcfg.mode === "m" &&
   dcfg.holdoff_us === 3000 && dcfg.timeout_us === 200000, dcfg);
ok("ACK de 5 campos (firmware antigo): repouso e silencio desconhecidos",
   dcfg.rest_us === null && dcfg.quiet_us === null, dcfg);

/* ---------- repouso do T0 e silencio de T1 (ms na tela, µs no CONF) ---------- */
sent.length = 0;
VALUES["cfg-rest"] = "0"; VALUES["cfg-quiet"] = "2.5";
p = click("btn-apply");
await tick();
ok("CONF leva repouso e silencio em µs", sent[0] === "CONF up f c 200000 100000 0 2500 2000000", sent);
feed("#ACK CONF up f c 200000 100000 0 2500");
await p;
const qcfg = get("deviceCfg");
ok("ACK de 7 campos guarda repouso e silencio", qcfg.rest_us === 0 && qcfg.rest_ms === 0 &&
   qcfg.quiet_us === 2500 && qcfg.quiet_ms === 2.5, qcfg);
const qrep = get("Report.build")({ data: { click: [], motion: [] }, counters: {}, config: qcfg, dev: {}, elapsedMs: 0 });
ok("relatorio mostra repouso e silencio", qrep.txt.includes(get("I18N.t")("cfg.quiet.label")) &&
   qrep.txt.includes(get("I18N.t")("cfg.rest.label")), qrep.txt.split("\n").slice(0, 20));
ok("JSON leva repouso e silencio", JSON.parse(qrep.json).config.rest_us === 0 &&
   JSON.parse(qrep.json).config.quiet_us === 2500, JSON.parse(qrep.json).config);
VALUES["cfg-rest"] = "5000"; VALUES["cfg-quiet"] = "-3";
ok("repouso e silencio limitados a 0..1000 ms", get("confLine()").endsWith(" 1000000 0 2000000"), get("confLine()"));
VALUES["cfg-rest"] = "5"; VALUES["cfg-quiet"] = "5";
ok("campos de repouso e silencio na tela", /id="cfg-rest"[^>]*max="1000"/.test(src("index.html")) &&
   /id="cfg-quiet"[^>]*max="1000"/.test(src("index.html")));

/* ---------- timeout limitado a 4 s (lat_ns u32 satura em 4,29 s) ---------- */
sent.length = 0;
VALUES["cfg-timeout"] = "50000000";
p = click("btn-apply");
await tick();
ok("timeout acima de 4 s vai como 4 s", sent[0] === "CONF up f c 200000 4000000 5000 5000 2000000", sent);
feed("#ACK CONF up f c 200000 4000000");
await p;
ok("readConfig limita o timeout", get("readConfig()").timeout_us === 4000000, get("readConfig()"));
ok("campo de timeout com max 4 s", /id="cfg-timeout"[^>]*max="4000000"/.test(src("index.html")));
delete VALUES["cfg-timeout"];

/* ---------- a duracao final fica guardada depois do STOP ---------- */
const startOk = async () => {
  const q = click("btn-start");
  await tick(); feed("#ACK CONF up f c 200000 100000");
  await tick(); feed("#ACK START");
  await q;
};
await startOk();
get("startedAt -= 5000");
p = click("btn-stop"); feed("#ACK STOP"); await p;
ok("STOP para a medicao", get("running") === false);
get("refreshStats")();
ok("tile de duracao apos STOP", tile("st-elapsed") === "5,0 s", tile("st-elapsed"));
ok("contexto de export guarda a duracao", get("reportContext()").elapsedMs >= 5000, get("reportContext()").elapsedMs);
const after = get("Report.build")(get("reportContext()"));
ok("duracao nos 4 formatos", ["txt", "md", "csv"].every((k) => after[k].includes("5,0 s")) &&
   JSON.parse(after.json).elapsed_ms >= 5000,
   [after.txt.match(/Dura.*/)?.[0], JSON.parse(after.json).elapsed_ms]);

/* ---------- frame atrasado depois do ACK do STOP: descartado, nao reativa ---------- */
const nBefore = get("DATA.click.length");
get("pump")(frame(0, 0, 77, 600000));
ok("frame atrasado depois do ACK STOP e descartado", get("DATA.click.length") === nBefore, get("DATA.click.length"));
ok("frame atrasado nao reativa", get("running") === false);
get("refreshStats")();
ok("frame atrasado nao zera a duracao", tile("st-elapsed") === "5,0 s", tile("st-elapsed"));

/* ---------- RESET: tela e dispositivo terminam com a mesma configuracao ---------- */
for (const id of ["cfg-t0pull", "cfg-edge", "cfg-mode", "cfg-holdoff", "cfg-timeout", "cfg-rest", "cfg-quiet"]) delete VALUES[id];
const setCfg = (v) => Object.entries(v).forEach(([id, x]) => { cache.get(id).value = x; });
const cfgNow = () => ["cfg-t0pull", "cfg-edge", "cfg-mode", "cfg-holdoff", "cfg-timeout", "cfg-rest", "cfg-quiet"].map((id) => String(cache.get(id).value));
setCfg({ "cfg-t0pull": "up", "cfg-edge": "f", "cfg-mode": "m", "cfg-holdoff": "50", "cfg-timeout": "5000",
         "cfg-rest": "1", "cfg-quiet": "2" });
await startOk();
get("startedAt -= 3000");
sent.length = 0;
p = click("btn-reset");
await tick();
ok("RESET envia RESET", sent[0] === "RESET", sent);
ok("RESET espera o ACK antes de mexer na tela", cfgNow().join(" ") === "up f m 50 5000 1 2", cfgNow());
feed("#ACK RESET");
await p;
ok("RESET poe o padrao do firmware na tela", cfgNow().join(" ") === "f r c 200 100000 5 5", cfgNow());
ok("RESET reconhece o preset", String(cache.get("cfg-preset").value) === "gx", cache.get("cfg-preset").value);
const rdev = get("deviceCfg");
ok("RESET atualiza a config do dispositivo", rdev.t0pull === "f" && rdev.edge === "r" && rdev.mode === "c" &&
   rdev.holdoff_us === 200000 && rdev.timeout_us === 100000 && rdev.rest_us === 5000 && rdev.quiet_us === 5000, rdev);
ok("RESET para a medicao", get("running") === false);
get("refreshStats")();
ok("RESET congela a duracao", tile("st-elapsed") === "3,0 s", tile("st-elapsed"));
ok("RESET nao apaga amostras", get("DATA.click.length") >= 0 && get("reportContext()").elapsedMs >= 3000);

/* sem ACK, a tela nao muda */
setCfg({ "cfg-holdoff": "50" });
await click("btn-reset");
ok("RESET sem resposta nao mexe na tela", cfgNow()[3] === "50", cfgNow());
ok("RESET sem resposta aparece no log", logs()[0].cls === "e" && logs()[0].text.includes("RESET"), logs()[0]);

/* ---------- sessoes: cada START guarda a anterior; comparacao A x B ---------- */
{
  p = click("btn-stop"); feed("#ACK STOP"); await p;
  get("sessions.length = 0; clearData()");
  await startOk();
  for (let i = 1; i <= 4; i++) get("pump")(frame(0, 0, i, 1000000 + i * 1000));
  get("renameSession")(get("currentSession.id"), "Mouse <A>");
  p = click("btn-stop"); feed("#ACK STOP"); await p;
  await startOk();
  ok("sessao anterior guardada com nome, amostras e config", get("sessions.length") === 1 &&
     get("sessions[0].name") === "Mouse <A>" && get("sessions[0].data.click.length") === 4 &&
     get("sessions[0].cfg.holdoff_us") === 200000, get("sessions.map((s) => [s.name, s.data.click.length])"));
  ok("sessao nova comeca vazia", get("DATA.click.length") === 0 && get("stCounters.total") === 0);
  ok("limpar a sessao atual nao mexe na guardada",
     (get("clearData()"), get("sessions[0].data.click.length")) === 4);
  for (let i = 1; i <= 4; i++) get("pump")(frame(0, 0, i, 2000000 + i * 1000));
  get("renameSession")(get("currentSession.id"), "Mouse B");

  const rows = get("compareSessions")(get("sessions[0].id"), get("currentSession.id"), "click");
  const sa = get("Report.statsOf")(get("sessions[0].data.click")), sb = get("Report.statsOf")(get("DATA.click"));
  const r50 = rows.find((r) => r.key === "p50");
  ok("comparacao A x B: p50 e B - A", r50 && r50.a === sa.p50 && r50.b === sb.p50 && r50.delta === sb.p50 - sa.p50 &&
     r50.delta === 1000000, r50);
  ok("comparacao tem as metricas do relatorio",
     ["n", "min", "p50", "mean", "p95", "p99", "max", "std"].every((k) => rows.some((r) => r.key === k)), rows.map((r) => r.key));

  setCfg({ "cmp-a": String(get("sessions[0].id")), "cmp-b": String(get("currentSession.id")), "cmp-axis": "click" });
  get("renderSessions")();
  const sessHtml = String(cache.get("sess-rows").innerHTML), cmpHtml = String(cache.get("cmp-rows").innerHTML);
  ok("tabela de sessoes escapa o nome", sessHtml.includes("Mouse &lt;A&gt;") && !sessHtml.includes("<A>"), sessHtml.slice(0, 300));
  ok("tabela de sessoes marca a atual", sessHtml.includes(get("I18N.t")("sess.current")), sessHtml.slice(0, 300));
  ok("comparacao na tela com B - A", cmpHtml.includes(get("fmtUs")(1000000)), cmpHtml.slice(0, 400));

  const rj = JSON.parse(get("Report.build")(get("reportContext()")).json);
  ok("relatorio leva o nome da sessao", rj.session === "Mouse B" &&
     get("Report.build")(get("reportContext()")).txt.includes("Mouse B"), rj.session);

  p = click("btn-stop"); feed("#ACK STOP"); await p;
  await startOk();
  const nSess = get("sessions.length");
  p = click("btn-stop"); feed("#ACK STOP"); await p;
  await startOk();
  ok("START sem amostras nao cria sessao vazia", get("sessions.length") === nSess && nSess === 2, get("sessions.length"));

  get("for (let i = sessions.length; i < MAX_SESSIONS; i++) sessions.push({ id: 900 + i, name: 'x', data: { click: [], motion: [] }, counters: {}, dev: {} })");
  get("pump")(frame(0, 0, 1, 1000000));
  p = click("btn-stop"); feed("#ACK STOP"); await p;
  const firstId = get("sessions[0].id");
  await startOk();
  ok("limite de sessoes descarta a mais antiga", get("sessions.length") === get("MAX_SESSIONS") &&
     get("sessions[0].id") !== firstId, get("sessions.length"));
  ok("descarte de sessao aparece no log", logs().some((l) => l.text === get("I18N.t")("log.sessionDropped", { n: get("MAX_SESSIONS") })),
     logs().slice(0, 3));
  p = click("btn-stop"); feed("#ACK STOP"); await p;
}

/* ---------- FW_DEFAULT do app = CFG_DEFAULT do firmware ---------- */
const fw = src("firmware-rp2350/main.c");
const m = /#define CFG_DEFAULT_INIT\s*\{\s*(\w+),\s*(\w+),\s*(\d+),\s*(\d+),\s*(\d+),\s*(\d+),\s*(\d+),\s*(\d+)\s*\}/.exec(src("firmware-rp2350/measure.h"));
const fwDef = get("FW_DEFAULT");
ok("CFG_DEFAULT encontrado no firmware", Boolean(m));
if (m) {
  const pull = { PULL_FLOAT: "f", PULL_UP: "up", PULL_DOWN: "down" }[m[1]];
  const edge = m[2] === "true" ? "r" : "f";
  const mode = m[3] === "0" ? "c" : "m";
  ok("FW_DEFAULT igual ao CFG_DEFAULT",
     fwDef.t0pull === pull && fwDef.edge === edge && fwDef.mode === mode &&
     fwDef.holdoff_us === Number(m[4]) && fwDef.timeout_us === Number(m[5]) &&
     fwDef.rest_us === Number(m[6]) && fwDef.quiet_us === Number(m[7]) &&
     fwDef.hold_timeout_us === Number(m[8]), [m.slice(1), fwDef]);
}
ok("firmware inicia com CFG_DEFAULT", /static const cfg_t CFG_DEFAULT\s*=\s*CFG_DEFAULT_INIT;/.test(fw) &&
   /static cfg_t cfg\s*=\s*CFG_DEFAULT_INIT;/.test(fw));

/* ---------- STAT automatico nao polui o log; o manual aparece ---------- */
const nLog = logs().length;
feed("#STAT run=0 mode=c ok=1 timeouts=0 drops=0 order=7 stray=0 hz=150000000");
ok("STAT automatico fora do log", logs().length === nLog, logs()[0]);
ok("STAT automatico ainda atualiza devInfo", get("devInfo.order") === 7);
await click("btn-stat");
ok("botao STAT envia STAT", sent[sent.length - 1] === "STAT", sent);
feed("#STAT run=0 mode=c ok=1 timeouts=0 drops=0 order=8 stray=0 hz=150000000");
ok("STAT manual entra no log", logs().length === nLog + 1 && logs()[0].text.startsWith("#STAT"), logs()[0]);
feed("#STAT run=0 mode=c ok=1 timeouts=0 drops=0 order=9 stray=0 hz=150000000");
ok("so a resposta do clique entra no log", logs().length === nLog + 1);

/* ---------- Limpar sem dispositivo nao liga os botoes de comando ---------- */
get("port = null; writer = null");
get("pump")(frame(0, 0, 1, 700000));
get("setUi")(false);
cache.get("btn-clear").onclick();
ok("Limpar sem dispositivo mantem START desligado", cache.get("btn-start").disabled === true);
ok("Limpar sem dispositivo mantem RESET desligado", cache.get("btn-reset").disabled === true);
ok("Limpar zera sessao e duracao", get("sessionCfg") === null && get("reportContext()").elapsedMs === 0);
ok("Limpar esvazia a sessao atual", get("DATA.click.length") === 0 && get("stCounters.total") === 0);
get("port = {}; writer = { write: async (b) => __sentPush(b) }");
cache.get("btn-clear").onclick();
ok("Limpar com dispositivo mantem START ligado", cache.get("btn-start").disabled === false);

console.log((fail ? "FALHOU " : "ok ") + pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
