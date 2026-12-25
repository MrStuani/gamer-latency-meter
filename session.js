/* Medidor de Latência — estado da medição: amostras, contadores, duração,
   configuração confirmada pelo dispositivo e as sessões guardadas (memória e
   IndexedDB). Script clássico (sem módulos ES). */

"use strict";

/* ============================ estado global ============================ */
/* Amostras guardadas por eixo em cada sessão. Passando disso as novas não
   entram e são contadas (cut_click/cut_motion): o relatório e a tela avisam. */
const MAX_SAMPLES = 100000;
/* click/motion: {seq, t0, t1, lat} + {dx, dy, btn} com detalhe (F3).
   hold (F4, modo h): {seq, t0p, t0r, t1r, t1f, holdT1, holdT0, press, release, flags}, em ns. */
const DATA = { click: [], motion: [], hold: [] };
/* Métricas do modo h: cada uma vira um "eixo" {seq, lat} para a estatística,
   os gráficos e o relatório. release pode ser negativo. */
const HOLD_METRICS = ["hold_t1", "hold_t0", "press", "release"];
const HOLD_FIELD = { hold_t1: "holdT1", hold_t0: "holdT0", press: "press", release: "release" };
const hasData = (d) => Boolean(d.click.length || d.motion.length || (d.hold && d.hold.length));

let running = false;
let startedAt = 0;
let elapsedFinal = 0;      // duração congelada no STOP/RESET/desconexão
/* lost = frames que não chegaram (buraco no seq); corrupt = pacotes descartados no parser */
/* detail = amostras que receberam o pacote de detalhes do CH32 (F3) */
const emptyCounters = () => ({ total: 0, timeouts: 0, drops: 0, lost: 0, corrupt: 0, cut_click: 0, cut_motion: 0, cut_hold: 0, detail: 0, guessed: 0 });
let stCounters = emptyCounters();
/* Último seq recebido. null = desconhecido (depois de "Limpar", ou firmware
   sem número de sessão); 0 = START com número confirmado: o próximo é o 1. */
let lastSeq = null;
/* Quais frames entram (B2/B3). rxOpen fecha entre a limpeza do START e o ACK.
   rxSess é o número da sessão (byte 3 do frame) que o #ACK START informou;
   null = firmware v2.0.x, que manda sempre 0: aceita qualquer frame. */
let rxOpen = true;
let rxSess = null;
let rxAwaitStart = false;  // o app enviou START e espera o ACK

/* Chamado pelo parser a cada linha "#", antes de resolver o comando: os frames
   que vêm logo depois do ACK, na mesma leitura da serial, já seguem a regra
   nova. Frames até o ACK do STOP são válidos (o Pico ainda media); depois, não. */
function rxOnReply(t) {
  const m = /^#ACK START(?: (\d+))?/.exec(t);
  /* Com mais de um START a caminho, vale o último: o Pico fica na sessão dele. */
  if (m && rxAwaitStart && waiters.filter((w) => w.cmd === "START").length <= 1) {
    rxAwaitStart = false;
    rxSess = m[1] && Number(m[1]) > 0 ? Number(m[1]) : null;
    rxOpen = true;
    sessionCfg = deviceCfg;                      /* o último CONF antes deste START */
    statMode = "live"; statSess = rxSess; devBase = {}; devRaw = {};
    /* Com número, todo frame que passa é da sessão nova, que começa no seq 1.
       Sem número (v2.0.x) um frame antigo ainda pode chegar: seq desconhecido. */
    lastSeq = rxSess === null ? null : 0;
  } else if (/^#ACK (STOP|RESET)\b/.test(t)) {
    rxOpen = false;
    /* O RESET zera os contadores do Pico, mas as amostras continuam no app. */
    if (/^#ACK RESET/.test(t) && hasData(DATA)) statMode = "off";
  } else if (/^#ACK CONF /.test(t)) {
    /* O Pico mede com a configuração nova desde este ACK. Se ela é diferente
       da sessão, nada mais entra até o START da sessão nova (B1). */
    const cfg = parseAckConf(t);
    if (cfg) deviceCfg = cfg;
    if (running && cfg && !sameCfg(cfg, sessionCfg)) {
      rxOpen = false;
      if (!waiters.length && !opening) lateConf();   /* ninguém mais cuida deste ACK */
    }
  }
}
/* De quem são os contadores do #STAT/#DET que chegam. "live": da medição na
   tela; "sameSess": reconectou com amostras na tela, só valem os da mesma
   sessão (um Pico reiniciado manda zeros); "off": depois do RESET. O #ACK START
   volta a "live". */
let statMode = "live";
let statSess = null;
function statAccepted(sess) {
  if (rxAwaitStart || statMode === "off") return false;    /* START pendente: ainda são da anterior */
  if (statMode === "sameSess") return sess !== null && sess === statSess;
  return sess === null || rxSess === null || sess === rxSess;
}
/* O Pico só zera no START: depois de "Limpar", o que ele já tinha contado
   (devBase) é descontado. */
let devRaw = {}, devBase = {};
function setDevCounter(key, raw) {
  devRaw[key] = raw;
  devInfo[key] = Math.max(0, raw - (devBase[key] || 0));
}
/* #DET (F3): detalhes do report vindos do CH32 pela UART do medidor. */
const DET_KEYS = ["ok", "lost", "bad", "gap"];
const emptyDet = () => ({ det_on: 0, det_ok: 0, det_lost: 0, det_bad: 0, det_gap: 0 });
let devInfo = { ver: null, hz: null, order: 0, stray: 0, bounce: 0,
                fifo_full: 0, ring_ovf: 0, stall_t0: 0, stall_t1: 0, ...emptyDet() };
/* Contadores do #STAT que indicam borda perdida no medidor (protocol.md). */
const LOSS_KEYS = ["fifo_full", "ring_ovf", "stall_t0", "stall_t1"];
const devLoss = (d) => LOSS_KEYS.reduce((n, k) => n + (d[k] || 0), 0);
let lossLogged = 0;        // perdas já avisadas no log (o STAT automático chega a cada 2 s)
/* D4: parar sozinho após runTarget amostras válidas do eixo em teste (0 = sem
   limite). Vem do campo cfg-target: lido no START e quando o campo muda. */
let runTarget = 0;
const targetAxis = () => (sessionCfg && sessionCfg.mode === "m" ? "motion" : sessionCfg && sessionCfg.mode === "h" ? "hold" : "click");

let deviceCfg = null;      // última configuração confirmada pelo dispositivo (eco do #ACK CONF)
let sessionCfg = null;     // configuração confirmada da medição atual/última — vai para o relatório

/* ============================ sessões ============================ */
/* A medição atual vive nos globais acima (DATA, stCounters, devInfo...). Cada
   START guarda a anterior em `sessions`, que também vai para o IndexedDB do
   navegador quando ele deixa (Store, abaixo). */
const MAX_SESSIONS = 20;
const sessions = [];       // sessões guardadas, a mais antiga primeiro
let sessionSeq = 0;
/* meta = o que foi medido (Report.META_KEYS): mouse, firmware, polling... */
const emptyMeta = () => Report.META_KEYS.reduce((o, k) => { o[k] = ""; return o; }, {});
let currentSession = { id: ++sessionSeq, name: "", meta: emptyMeta() };   // a medição atual

const sessionName = (s) => s.name || I18N.t("sess.default", { n: s.id });

/* A medição atual no mesmo formato das guardadas (com referências vivas). */
function liveSession() {
  return { id: currentSession.id, name: currentSession.name, meta: currentSession.meta,
           startedAt, elapsedMs: elapsedNow(),
           cfg: sessionCfg, data: DATA, counters: stCounters, dev: devInfo, current: true };
}

/* Todas, a mais antiga primeiro; a atual por último. */
const sessionList = () => sessions.concat([liveSession()]);

/* Antes de um START: guarda a medição atual (se tiver amostras) como sessão,
   com cópia das amostras, e abre uma sessão nova. Respeita MAX_SESSIONS. */
function archiveSession() {
  if (hasData(DATA)) {
    const s = liveSession();
    delete s.current;
    s.data = { click: DATA.click.slice(), motion: DATA.motion.slice(), hold: DATA.hold.slice() };
    s.counters = { ...stCounters };
    s.dev = { ...devInfo };
    s.meta = { ...currentSession.meta };
    pushSession(s);
    /* a próxima medição costuma ser do mesmo mouse: herda os campos (cópia) */
    currentSession = { id: ++sessionSeq, name: "", meta: { ...currentSession.meta } };
    storeSave();
  }
}

/* Junta uma sessão às guardadas, respeitando MAX_SESSIONS (a mais antiga sai). */
function pushSession(s, stored) {
  if (!stored) { s.key = newKey(); s.dirty = true; }
  sessions.push(s);
  if (sessions.length > MAX_SESSIONS) {
    for (const old of sessions.splice(0, sessions.length - MAX_SESSIONS)) Store.del.add(old.key);
    log.t(I18N.t("log.sessionDropped", { n: MAX_SESSIONS }));
  }
}

/* Apaga uma sessão guardada (não a atual). */
function deleteSession(id) {
  const i = sessions.findIndex((s) => s.id === id);
  if (i < 0) return false;
  Store.del.add(sessions.splice(i, 1)[0].key);
  storeSave();
  return true;
}

/* Apaga todas as guardadas, na página e no navegador. */
function forgetSessions() {
  sessions.length = 0;
  Store.clear = true;
  storeSave();
}

function findSession(id) {
  return id === currentSession.id ? liveSession() : sessions.find((s) => s.id === id) || null;
}

/* Muda um campo do que foi medido. false = campo desconhecido ou sessão inexistente. */
function setSessionMeta(id, key, value) {
  if (!Report.META_KEYS.includes(key)) return false;
  const s = id === currentSession.id ? currentSession : sessions.find((x) => x.id === id);
  if (!s) return false;
  s.meta[key] = Report.metaClean(value);
  if (s !== currentSession) { s.dirty = true; storeSave(); }
  return true;
}

const cleanName = (name) => String(name == null ? "" : name).replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, 40);
function renameSession(id, name) {
  const clean = cleanName(name);
  if (id === currentSession.id) currentSession.name = clean;
  else { const s = sessions.find((x) => x.id === id); if (s) { s.name = clean; s.dirty = true; storeSave(); } }
}

/* Amostras de um eixo de uma sessão ou de um grupo (lista de ids). Uma sessão
   devolve o próprio array (estatística em cache); um grupo, as amostras juntas. */
function axisSamples(ids, axis) {
  const list = (Array.isArray(ids) ? ids : [ids]).map(findSession).filter(Boolean);
  if (list.length === 1) return viewSamples(list[0].data, axis);
  return [].concat(...list.map((s) => viewSamples(s.data, axis)));
}

/* Comparação de um eixo entre duas sessões (ou dois grupos de sessões): as
   métricas do relatório, em ns (n em amostras), e a diferença B − A. null
   quando falta amostra. */
const COMPARE_KEYS = ["n", "min", "p50", "mean", "p95", "p99", "max", "std"];
function compareSessions(aId, bId, axis) {
  const sa = statsCached(axisSamples(aId, axis)), sb = statsCached(axisSamples(bId, axis));
  return COMPARE_KEYS.map((key) => {
    const va = sa ? sa[key] : null, vb = sb ? sb[key] : null;
    return { key, a: va, b: vb, delta: va === null || vb === null ? null : vb - va };
  });
}

/* D1: as sessões de um lado da comparação. Com o campo Mouse preenchido, todas
   as da mesma montagem (sameSetup) com amostras no eixo; sem ele, ou quando o
   outro lado é a mesma montagem (A contra A, para medir o piso), só a escolhida. */
/* Mesma montagem: o mesmo "o que foi medido" (menos a nota) e a mesma
   configuração. A duração máxima só conta no modo h. */
function sameSetup(a, b) {
  const ma = a.meta || {}, mb = b.meta || {};
  if (Report.META_KEYS.some((k) => k !== "note" && (ma[k] || "") !== (mb[k] || ""))) return false;
  if (!a.cfg || !b.cfg) return !a.cfg && !b.cfg;
  return CFG_KEYS.every((k) => a.cfg[k] === b.cfg[k] || (k === "hold_timeout_us" && a.cfg.mode !== "h"));
}
function sessionGroup(id, otherId, axis) {
  const me = findSession(id), other = findSession(otherId);
  const mouse = me && me.meta ? me.meta.mouse : "";
  if (!mouse || (other && sameSetup(me, other))) return [id];
  return sessionList().filter((s) => s.id === id ||
    (sameSetup(me, s) && viewSamples(s.data, axis).length)).map((s) => s.id);
}

/* D1: B − A das medianas com intervalo de 95% (compare.js). opts: group (juntar
   sessões do mesmo mouse), floorNs (piso de uma comparação A contra A). */
function compareVerdict(aId, bId, axis, opts = {}) {
  const ga = opts.group ? sessionGroup(aId, bId, axis) : [aId];
  const gb = opts.group ? sessionGroup(bId, aId, axis) : [bId];
  const side = (g) => g.map(findSession).filter(Boolean).map((s) => sortedLat(viewSamples(s.data, axis)));
  const r = Compare.diffOfMedians(side(ga), side(gb), { floor: opts.floorNs || 0, sorted: true });
  return r && { ...r, idsA: ga, idsB: gb };
}

/* Latências ordenadas de um array de amostras, com cache como statsCached. */
const sortedCache = new WeakMap();
function sortedLat(arr) {
  const n = arr.length, c = sortedCache.get(arr);
  if (c && c.n === n && c.first === arr[0] && c.last === arr[n - 1]) return c.s;
  const s = Float64Array.from(arr, (x) => x.lat).sort();
  sortedCache.set(arr, { n, first: arr[0], last: arr[n - 1], s });
  return s;
}

/* ============================ filtro de movimento (F3) ============================ */
/* Só o eixo de movimento, pelo tamanho do report: max(|dx|, |dy|) em contagens
   do mouse. Com o filtro, entram só as amostras com detalhe dentro da faixa
   (Report.inFilter). null = sem filtro. É da tela e dos relatórios; as
   leituras do JSON continuam todas, para importar de volta. */
let motionFilter = null;   // { min, max }, cada um número ou null
function setMotionFilter(min, max) {
  const n = (v) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Math.max(0, Math.round(Number(v))));
  min = n(min); max = n(max);
  motionFilter = min === null && max === null ? null : { min, max };
}

/* Detalhe chega depois da amostra (mesmo tamanho do array): esta versão entra
   na chave do cache do filtro. */
let detailVersion = 0;
const viewCache = new WeakMap();
const holdCache = new WeakMap();
function holdMetric(hold, key) {
  const n = hold.length;
  let c = holdCache.get(hold);
  if (!c || c.n !== n || c.first !== hold[0] || c.last !== hold[n - 1]) { c = { n, first: hold[0], last: hold[n - 1] }; holdCache.set(hold, c); }
  if (!c[key]) { const f = HOLD_FIELD[key]; c[key] = hold.map((r) => ({ seq: r.seq, lat: r[f] })); }
  return c[key];
}

function viewSamples(data, axis) {
  if (HOLD_FIELD[axis]) return holdMetric(data.hold || [], axis);
  const arr = data[axis] || [];
  if (axis !== "motion" || !motionFilter) return arr;
  const key = motionFilter.min + ":" + motionFilter.max + ":" + detailVersion;
  const n = arr.length, c = viewCache.get(arr);
  if (c && c.key === key && c.n === n && c.first === arr[0] && c.last === arr[n - 1]) return c.v;
  const v = arr.filter((r) => Report.inFilter(r, motionFilter));
  viewCache.set(arr, { key, n, first: arr[0], last: arr[n - 1], v });
  return v;
}

/* ============================ estatísticas ============================ */
/* Estatística da tela, com cache: ordenar 100 mil amostras a cada redesenho
   trava a página. Os arrays de amostras só crescem (push) ou são esvaziados,
   então tamanho + primeira e última amostra identificam o conteúdo. O export
   (Report.build) sempre calcula de novo. */
const statsCache = new WeakMap();
function statsCached(arr) {
  const n = arr.length, c = statsCache.get(arr);
  if (c && c.n === n && c.first === arr[0] && c.last === arr[n - 1]) return c.st;
  const st = Report.statsOf(arr);
  statsCache.set(arr, { n, first: arr[0], last: arr[n - 1], st });
  return st;
}

/* Duração: ao vivo durante a medição; depois dela, o valor congelado no fim. */
const elapsedNow = () => (running && startedAt ? Date.now() - startedAt : elapsedFinal);

function stopClock() {
  if (running && startedAt) elapsedFinal = Date.now() - startedAt;
  running = false;
}

/* Configuração no formato de readConfig(), a partir dos valores do firmware.
   rest/quiet null = firmware antigo, que não informa esses campos. */
function cfgOf(t0pull, edge, mode, holdoff_us, timeout_us, rest_us = null, quiet_us = null, hold_timeout_us = null) {
  const ms = (us) => (us === null ? null : us / 1000);
  return { t0pull, edge, mode, holdoff_ms: holdoff_us / 1000, holdoff_us, timeout_us,
           rest_ms: ms(rest_us), rest_us, quiet_ms: ms(quiet_us), quiet_us,
           hold_timeout_ms: ms(hold_timeout_us), hold_timeout_us };
}

/* "#ACK CONF up f c 200000 100000 5000 5000 2000000" -> configuração confirmada.
   O firmware até a v1.0.1 ecoa só os 5 primeiros campos; até a v2.3.0, 7. */
function parseAckConf(t) {
  const m = /^#ACK CONF (\S+) ([rf]) ([cmh]) (\d+) (\d+)(?: (\d+) (\d+)(?: (\d+))?)?/.exec(t);
  if (!m) return null;
  const opt = (v) => (v === undefined ? null : Number(v));
  return cfgOf(m[1], m[2], m[3], Number(m[4]), Number(m[5]), opt(m[6]), opt(m[7]), opt(m[8]));
}

/* Duas configurações iguais: os campos que o firmware ecoa no #ACK CONF. */
const CFG_KEYS = ["t0pull", "edge", "mode", "holdoff_us", "timeout_us", "rest_us", "quiet_us", "hold_timeout_us"];
const sameCfg = (a, b) => Boolean(a && b) && CFG_KEYS.every((k) => a[k] === b[k]);

function clearData() {
  DATA.click.length = 0; DATA.motion.length = 0; DATA.hold.length = 0;
  stCounters = emptyCounters();
  lastSeq = null;
  devBase = { ...devRaw };
  if (statMode !== "live") statMode = "live";      /* sem amostras não há o que proteger */
  devInfo.order = 0; devInfo.stray = 0; devInfo.bounce = 0;
  for (const k of LOSS_KEYS) devInfo[k] = 0;
  Object.assign(devInfo, emptyDet());
  lossLogged = 0;
}

/* Espelho do CFG_DEFAULT de firmware-rp2350/main.c: é o que o dispositivo usa
   depois do RESET. tests/app.smoke.mjs confere que os dois não divergem. */
const FW_DEFAULT = cfgOf("f", "r", "c", 200000, 100000, 5000, 5000, 2000000);

function reportContext() {
  return {
    data: DATA,
    counters: stCounters,
    config: sessionCfg || readConfig(),
    dev: devInfo,
    elapsedMs: elapsedNow(),
    startedAt,
    sessionName: sessionName(currentSession),
    meta: currentSession.meta,
    filter: motionFilter
  };
}

/* ======================= exportar e importar sessões (D2) ======================= */
/* Uma sessão sai como um relatório JSON comum (report@2); todas, num pacote
   sessions@1 com a lista de relatórios. Importar lê os dois e o report@1. */
const SESS_SCHEMA = "gamer-latency-meter/sessions@1";
const REPORT_SCHEMAS = ["gamer-latency-meter/report@1", "gamer-latency-meter/report@2", "gamer-latency-meter/report@3"];
/* cabe o maior "exportar todas": MAX_SESSIONS + 1 sessões de MAX_SAMPLES no modo h */
const IMPORT_MAX_BYTES = 256 * 1024 * 1024;

function sessionContext(s) {
  return { data: s.data, counters: s.counters || {}, config: s.cfg || {}, dev: s.dev || {},
           elapsedMs: s.elapsedMs || 0, startedAt: s.startedAt || 0, sessionName: sessionName(s), meta: s.meta };
}

function sessionJson(id) {
  const s = findSession(id);
  return s ? Report.build(s.current ? reportContext() : sessionContext(s)).json : null;
}

/* As guardadas e a atual, se tiver amostras. */
function allSessionsJson() {
  const list = sessionList().filter((s) => hasData(s.data));
  return JSON.stringify({ schema: SESS_SCHEMA, exported_at: new Date().toISOString(),
                          reports: list.map((s) => JSON.parse(sessionJson(s.id))) }) + "\n";
}

/* Validação do que vem de fora: qualquer campo fora do esperado recusa o
   relatório inteiro (não dá para confiar no resto). Texto passa por
   cleanName/metaClean e é escapado na tela (esc, em app.js). */
const isU32 = (v) => Number.isInteger(v) && v >= 0 && v <= 0xffffffff;
const ONE_OF = { t0pull: ["f", "up", "down"], edge: ["r", "f"], mode: ["c", "m", "h"] };

function cfgFrom(c) {
  if (!c || typeof c !== "object") return null;
  if (c.t0pull == null && c.edge == null && c.mode == null) return null;   // sessão sem config
  for (const k of Object.keys(ONE_OF)) if (!ONE_OF[k].includes(c[k])) throw new Error("config." + k);
  if (!isU32(c.holdoff_us) || !isU32(c.timeout_us)) throw new Error("config");
  for (const k of ["rest_us", "quiet_us", "hold_timeout_us"]) if (c[k] != null && !isU32(c[k])) throw new Error("config." + k);
  return cfgOf(c.t0pull, c.edge, c.mode, c.holdoff_us, c.timeout_us, c.rest_us ?? null, c.quiet_us ?? null, c.hold_timeout_us ?? null);
}

function readingsFrom(ax) {
  if (ax === undefined || ax === null) return [];
  if (typeof ax !== "object" || !Array.isArray(ax.readings) || ax.readings.length > MAX_SAMPLES) throw new Error("axes");
  return ax.readings.map((r) => {
    if (!r || !isU32(r.seq) || typeof r.latency_ns !== "number" || !Number.isFinite(r.latency_ns) ||
        r.latency_ns < 0 || r.latency_ns > 1e10) throw new Error("readings");
    const out = { seq: r.seq, t0: null, t1: null, lat: r.latency_ns };
    /* F3 (report@3): detalhe do report, opcional, os três juntos */
    if (r.dx !== undefined || r.dy !== undefined || r.buttons !== undefined) {
      const i16 = (v) => Number.isInteger(v) && v >= -32768 && v <= 32767;
      if (!i16(r.dx) || !i16(r.dy) || !Number.isInteger(r.buttons) || r.buttons < 0 || r.buttons > 255) throw new Error("readings.detail");
      out.dx = r.dx; out.dy = r.dy; out.btn = r.buttons;
      if (r.guessed === true) out.guess = 1;
    }
    return out;
  });
}

/* F4: leituras de duração (axes.hold.readings) -> DATA.hold. */
function holdFrom(ax) {
  if (ax === undefined || ax === null) return [];
  if (typeof ax !== "object" || !Array.isArray(ax.readings) || ax.readings.length > MAX_SAMPLES) throw new Error("axes.hold");
  const ns = (v, neg) => typeof v === "number" && Number.isFinite(v) && v <= 1e10 && (neg ? v >= -1e10 : v >= 0);
  return ax.readings.map((r) => {
    if (!r || !isU32(r.seq) || !ns(r.hold_t1_ns) || !ns(r.hold_t0_ns) || !ns(r.press_ns) || !ns(r.release_ns, true) ||
        !(r.flags === undefined || (Number.isInteger(r.flags) && r.flags >= 0 && r.flags <= 255))) throw new Error("readings.hold");
    return { seq: r.seq, t0p: null, t0r: null, t1r: null, t1f: null, holdT1: r.hold_t1_ns, holdT0: r.hold_t0_ns,
             press: r.press_ns, release: r.release_ns, flags: r.flags || 0 };
  });
}

/* Um relatório (report@1/@2/@3) -> sessão guardada, ou null se não for válido. */
function sessionFromReport(j) {
  try {
    if (!j || typeof j !== "object" || !REPORT_SCHEMAS.includes(j.schema)) return null;
    if (!j.axes || typeof j.axes !== "object" || Array.isArray(j.axes)) return null;
    const data = { click: readingsFrom(j.axes.click), motion: readingsFrom(j.axes.motion), hold: holdFrom(j.axes.hold) };
    const k = j.counters && typeof j.counters === "object" ? j.counters : {};
    const num = (v) => (isU32(v) ? v : 0);
    const counters = emptyCounters();
    for (const key of Object.keys(counters)) counters[key] = num(k[key]);
    counters.cut_click = num(j.axes.click && j.axes.click.cut);
    counters.cut_motion = num(j.axes.motion && j.axes.motion.cut);
    counters.cut_hold = num(j.axes.hold && j.axes.hold.cut);
    const dev = { ver: typeof j.firmware === "string" ? j.firmware.replace(/[\u0000-\u001f\u007f]+/g, " ").slice(0, 80) : null,
                  hz: isU32(j.clock_hz) ? j.clock_hz : null,
                  order: num(k.order), stray: num(k.stray), bounce: num(k.bounce) };
    for (const key of LOSS_KEYS) dev[key] = num(k[key]);
    Object.assign(dev, emptyDet());
    for (const key of DET_KEYS) dev["det_" + key] = num(k["detail_" + key]);
    dev.det_on = dev.det_ok || dev.det_lost ? 1 : 0;
    const meta = emptyMeta();
    for (const key of Report.META_KEYS) meta[key] = Report.metaClean(j.meta && j.meta[key]);
    const started = typeof j.started_at === "string" ? Date.parse(j.started_at) : NaN;
    return { id: 0, name: cleanName(j.session), meta, cfg: cfgFrom(j.config),
             startedAt: Number.isFinite(started) ? started : 0,
             elapsedMs: isU32(j.elapsed_ms) ? j.elapsed_ms : 0, data, counters, dev };
  } catch (e) {
    return null;
  }
}

/* A mesma medição já está no app? Uma cópia contaria como sessão independente
   na comparação. Resumo (FNV-1a) das leituras e, se os dois têm, o início. */
function dataSig(d) {
  let h = 2166136261;
  const mix = (v) => { h = Math.imul(h ^ (v | 0), 16777619); h ^= h >>> 15; };
  for (const [arr, keys] of [[d.click, ["seq", "lat"]], [d.motion, ["seq", "lat"]], [d.hold || [], ["seq", "holdT1", "holdT0", "press"]]]) {
    mix(arr.length);
    for (const r of arr) for (const k of keys) mix(r[k]);
  }
  return h >>> 0;
}

/* Texto de um arquivo importado. Devolve { ok, bad, dup } (relatórios aceitos,
   recusados e repetidos) ou { ok: 0, bad: 0, error: true } se o arquivo não é nosso. */
function importSessionsText(text) {
  let j = null;
  try { j = JSON.parse(text); } catch (e) { j = null; }
  let list = null;
  if (j && j.schema === SESS_SCHEMA && Array.isArray(j.reports)) list = j.reports;
  else if (j && REPORT_SCHEMAS.includes(j.schema)) list = [j];
  if (!list) { log.e(I18N.t("log.importBad")); return { ok: 0, bad: 0, error: true }; }
  let ok = 0, bad = 0, dup = 0;
  const known = sessionList().filter((s) => hasData(s.data)).map((s) => ({ sig: dataSig(s.data), at: s.startedAt }));
  for (const r of list) {
    const s = sessionFromReport(r);
    if (!s) { bad++; continue; }
    if (hasData(s.data)) {
      const me = { sig: dataSig(s.data), at: s.startedAt };
      if (known.some((k) => k.sig === me.sig && (!k.at || !me.at || k.at === me.at))) { dup++; continue; }
      known.push(me);
    }
    s.id = ++sessionSeq;
    pushSession(s);
    ok++;
  }
  (bad ? log.e : log.m)(I18N.t("log.imported", { ok, bad }));
  if (dup) log.m(I18N.t("log.importDup", { n: dup }));
  storeSave();
  return { ok, bad, dup };
}

/* ======================= guardar no navegador (IndexedDB) ======================= */
/* As sessões guardadas sobrevivem a fechar a página. Sem IndexedDB (modo
   privado, bloqueado) o app segue só em memória e avisa (sess.storeOff). */
const Store = { ok: null, db: null, timer: null, del: new Set(), clear: false };

/* Cada sessão tem a própria chave no banco e só o que mudou é gravado: outra aba
   aberta não perde as dela. Começa pela hora, para voltar na ordem em que foi
   guardada. Registros antigos têm chaves 0, 1, ... e vêm antes. */
let keySeq = 0;
const newKey = () => Date.now().toString(36).padStart(9, "0") + "-" + (++keySeq).toString(36).padStart(5, "0") +
                     "-" + Math.random().toString(36).slice(2, 10);

function storeOff() {
  Store.ok = false; Store.db = null;
  log.e(I18N.t("sess.storeOff"));
}

/* Abre o banco e carrega o que estiver lá. Sempre resolve. */
function storeInit() {
  return new Promise((resolve) => {
    let req;
    try {
      if (typeof indexedDB === "undefined" || !indexedDB) throw new Error("no indexedDB");
      req = indexedDB.open("gamer-latency-meter", 1);
    } catch (e) { storeOff(); resolve(); return; }
    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains("sessions")) db.createObjectStore("sessions");
    };
    req.onerror = req.onblocked = () => { storeOff(); resolve(); };
    req.onsuccess = (e) => {
      Store.db = e.target.result; Store.ok = true;
      storeLoad().then(resolve, () => { storeOff(); resolve(); });
    };
  });
}

function storeLoad() {
  return new Promise((resolve, reject) => {
    try {
      const st = Store.db.transaction("sessions", "readonly").objectStore("sessions");
      const keys = st.getAllKeys(), req = st.getAll();     /* mesma transação, mesma ordem */
      req.onerror = keys.onerror = reject;
      req.onsuccess = (e) => {
        const recs = Array.isArray(e.target.result) ? e.target.result : [];
        recs.forEach((rec, i) => {
          const s = sessionFromRecord(rec);
          if (s) { s.key = keys.result[i]; pushSession(s, true); }
        });
        storeSave();
        /* a atual (vazia) fica com o número depois das restauradas */
        if (recs.length && !hasData(DATA)) currentSession.id = ++sessionSeq;
        resolve();
      };
    } catch (e) { reject(e); }
  });
}

const toRecord = (s) => ({ v: 1, name: s.name, meta: s.meta, cfg: s.cfg, startedAt: s.startedAt,
                           elapsedMs: s.elapsedMs, data: s.data, counters: s.counters, dev: s.dev });

/* O banco é da mesma origem, mas confere o formato: um registro estragado
   (ou de outra versão) é ignorado em vez de quebrar a página. */
function sessionFromRecord(r) {
  try {
    if (!r || r.v !== 1 || !r.data || !Array.isArray(r.data.click) || !Array.isArray(r.data.motion)) return null;
    const okRow = (x) => x && isU32(x.seq) && typeof x.lat === "number" && Number.isFinite(x.lat);
    const okHold = (x) => x && isU32(x.seq) && ["holdT1", "holdT0", "press", "release"].every((k) => typeof x[k] === "number" && Number.isFinite(x[k]));
    const data = { click: r.data.click.filter(okRow).slice(0, MAX_SAMPLES),
                   motion: r.data.motion.filter(okRow).slice(0, MAX_SAMPLES),
                   hold: Array.isArray(r.data.hold) ? r.data.hold.filter(okHold).slice(0, MAX_SAMPLES) : [] };
    const meta = emptyMeta();
    for (const k of Report.META_KEYS) meta[k] = Report.metaClean(r.meta && r.meta[k]);
    let cfg = null;
    try { cfg = cfgFrom(r.cfg); } catch (e) { cfg = null; }
    return { id: ++sessionSeq, name: cleanName(r.name), meta, cfg,
             startedAt: Number.isFinite(r.startedAt) ? r.startedAt : 0,
             elapsedMs: Number.isFinite(r.elapsedMs) ? r.elapsedMs : 0, data,
             counters: { ...emptyCounters(), ...(r.counters || {}) }, dev: { ...(r.dev || {}) } };
  } catch (e) {
    return null;
  }
}

/* Grava daqui a pouco (várias mudanças seguidas viram uma gravação). */
function storeSave() {
  if (!Store.ok) return;
  clearTimeout(Store.timer);
  Store.timer = setTimeout(storeFlush, 300);
}

/* Grava agora só o que mudou. Sempre resolve; se falhar, fica para a próxima. */
function storeFlush() {
  clearTimeout(Store.timer);
  const put = sessions.filter((s) => s.dirty), del = [...Store.del], clear = Store.clear;
  if (!Store.ok || !(put.length || del.length || clear)) return Promise.resolve();
  put.forEach((s) => { s.dirty = false; });
  Store.del.clear(); Store.clear = false;
  return new Promise((resolve) => {
    let failed = false;
    const fail = () => {
      if (failed) return;                        /* onerror e onabort vêm os dois */
      failed = true;
      put.forEach((s) => { s.dirty = true; });
      del.forEach((k) => Store.del.add(k));
      Store.clear = Store.clear || clear;
      log.e(I18N.t("log.storeFail")); resolve();
    };
    try {
      const tx = Store.db.transaction("sessions", "readwrite");
      const st = tx.objectStore("sessions");
      if (clear) st.clear();
      del.forEach((k) => st.delete(k));
      put.forEach((s) => st.put(toRecord(s), s.key));
      tx.oncomplete = () => resolve();
      tx.onerror = tx.onabort = fail;
    } catch (e) { fail(); }
  });
}
