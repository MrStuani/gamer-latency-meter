/* Medidor de Latência — estado da medição: amostras, contadores, duração e
   configuração confirmada pelo dispositivo. Script clássico (sem módulos ES). */

"use strict";

/* ============================ estado global ============================ */
/* Amostras guardadas por eixo em cada sessão. Passando disso as novas não
   entram e são contadas (cut_click/cut_motion): o relatório e a tela avisam. */
const MAX_SAMPLES = 100000;
const DATA = { click: [], motion: [] };   // {seq, t0, t1, lat}

let running = false;
let startedAt = 0;
let elapsedFinal = 0;      // duração congelada no STOP/RESET/desconexão
/* lost = frames que não chegaram (buraco no seq); corrupt = pacotes descartados no parser */
const emptyCounters = () => ({ total: 0, timeouts: 0, drops: 0, lost: 0, corrupt: 0, cut_click: 0, cut_motion: 0 });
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
  if (m && rxAwaitStart) {
    rxAwaitStart = false;
    rxSess = m[1] && Number(m[1]) > 0 ? Number(m[1]) : null;
    rxOpen = true;
    /* Com número, todo frame que passa é da sessão nova, que começa no seq 1.
       Sem número (v2.0.x) um frame antigo ainda pode chegar: seq desconhecido. */
    lastSeq = rxSess === null ? null : 0;
  } else if (/^#ACK (STOP|RESET)\b/.test(t)) {
    rxOpen = false;
  } else if (running && /^#ACK CONF /.test(t)) {
    /* O Pico mede com a configuração nova desde este ACK. Se ela é diferente
       da sessão, nada mais entra até o START da sessão nova (B1). */
    const cfg = parseAckConf(t);
    if (cfg && !sameCfg(cfg, sessionCfg)) rxOpen = false;
  }
}
let devInfo = { ver: null, hz: null, order: 0, stray: 0, bounce: 0,
                fifo_full: 0, ring_ovf: 0, stall_t0: 0, stall_t1: 0 };
/* Contadores do #STAT que indicam borda perdida no medidor (protocol.md). */
const LOSS_KEYS = ["fifo_full", "ring_ovf", "stall_t0", "stall_t1"];
const devLoss = (d) => LOSS_KEYS.reduce((n, k) => n + (d[k] || 0), 0);
let lossLogged = 0;        // perdas já avisadas no log (o STAT automático chega a cada 2 s)
/* D4: parar sozinho após runTarget amostras válidas do eixo em teste (0 = sem
   limite). Vem do campo cfg-target: lido no START e quando o campo muda. */
let runTarget = 0;
const targetAxis = () => (sessionCfg && sessionCfg.mode === "m" ? "motion" : "click");

let deviceCfg = null;      // última configuração confirmada pelo dispositivo (eco do #ACK CONF)
let sessionCfg = null;     // configuração confirmada da medição atual/última — vai para o relatório

/* ============================ sessões ============================ */
/* A medição atual vive nos globais acima (DATA, stCounters, devInfo...). Cada
   START guarda a anterior em `sessions`, só em memória: fechar a página perde
   o que não foi exportado. */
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
  if (DATA.click.length || DATA.motion.length) {
    const s = liveSession();
    delete s.current;
    s.data = { click: DATA.click.slice(), motion: DATA.motion.slice() };
    s.counters = { ...stCounters };
    s.dev = { ...devInfo };
    s.meta = { ...currentSession.meta };
    sessions.push(s);
    if (sessions.length > MAX_SESSIONS) {
      sessions.splice(0, sessions.length - MAX_SESSIONS);
      log.t(I18N.t("log.sessionDropped", { n: MAX_SESSIONS }));
    }
    /* a próxima medição costuma ser do mesmo mouse: herda os campos (cópia) */
    currentSession = { id: ++sessionSeq, name: "", meta: { ...currentSession.meta } };
  }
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
  return true;
}

function renameSession(id, name) {
  const clean = String(name || "").trim().slice(0, 40);
  if (id === currentSession.id) currentSession.name = clean;
  else { const s = sessions.find((x) => x.id === id); if (s) s.name = clean; }
}

/* Amostras de um eixo de uma sessão ou de um grupo (lista de ids). Uma sessão
   devolve o próprio array (estatística em cache); um grupo, as amostras juntas. */
function axisSamples(ids, axis) {
  const list = (Array.isArray(ids) ? ids : [ids]).map(findSession).filter(Boolean);
  if (list.length === 1) return list[0].data[axis];
  return [].concat(...list.map((s) => s.data[axis]));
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
   as que têm o mesmo mouse e amostras no eixo; sem ele, ou quando o outro lado
   é o mesmo mouse (A contra A, para medir o piso), só a escolhida. */
function sessionGroup(id, otherId, axis) {
  const me = findSession(id), other = findSession(otherId);
  const mouse = me && me.meta ? me.meta.mouse : "";
  if (!mouse || (other && other.meta && other.meta.mouse === mouse)) return [id];
  return sessionList().filter((s) => s.id === id ||
    (s.meta && s.meta.mouse === mouse && s.data[axis].length)).map((s) => s.id);
}

/* D1: B − A das medianas com intervalo de 95% (compare.js). opts: group (juntar
   sessões do mesmo mouse), floorNs (piso de uma comparação A contra A). */
function compareVerdict(aId, bId, axis, opts = {}) {
  const ga = opts.group ? sessionGroup(aId, bId, axis) : [aId];
  const gb = opts.group ? sessionGroup(bId, aId, axis) : [bId];
  const side = (g) => g.map(findSession).filter(Boolean).map((s) => sortedLat(s.data[axis]));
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
function cfgOf(t0pull, edge, mode, holdoff_us, timeout_us, rest_us = null, quiet_us = null) {
  const ms = (us) => (us === null ? null : us / 1000);
  return { t0pull, edge, mode, holdoff_ms: holdoff_us / 1000, holdoff_us, timeout_us,
           rest_ms: ms(rest_us), rest_us, quiet_ms: ms(quiet_us), quiet_us };
}

/* "#ACK CONF up f c 200000 100000 5000 5000" -> configuração confirmada.
   O firmware até a v1.0.1 ecoa só os 5 primeiros campos. */
function parseAckConf(t) {
  const m = /^#ACK CONF (\S+) ([rf]) ([cm]) (\d+) (\d+)(?: (\d+) (\d+))?/.exec(t);
  if (!m) return null;
  const opt = (v) => (v === undefined ? null : Number(v));
  return cfgOf(m[1], m[2], m[3], Number(m[4]), Number(m[5]), opt(m[6]), opt(m[7]));
}

/* Duas configurações iguais: os campos que o firmware ecoa no #ACK CONF. */
const CFG_KEYS = ["t0pull", "edge", "mode", "holdoff_us", "timeout_us", "rest_us", "quiet_us"];
const sameCfg = (a, b) => Boolean(a && b) && CFG_KEYS.every((k) => a[k] === b[k]);

function clearData() {
  DATA.click.length = 0; DATA.motion.length = 0;
  stCounters = emptyCounters();
  lastSeq = null;
  devInfo.order = 0; devInfo.stray = 0; devInfo.bounce = 0;
  for (const k of LOSS_KEYS) devInfo[k] = 0;
  lossLogged = 0;
}

/* Espelho do CFG_DEFAULT de firmware-rp2350/main.c: é o que o dispositivo usa
   depois do RESET. tests/app.smoke.mjs confere que os dois não divergem. */
const FW_DEFAULT = cfgOf("f", "r", "c", 200000, 100000, 5000, 5000);

function reportContext() {
  return {
    data: DATA,
    counters: stCounters,
    config: sessionCfg || readConfig(),
    dev: devInfo,
    elapsedMs: elapsedNow(),
    sessionName: sessionName(currentSession),
    meta: currentSession.meta
  };
}
