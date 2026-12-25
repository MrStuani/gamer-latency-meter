/* Medidor de Latência RP2350 — lado web (WebSerial, sem dependências).
   Interface e inicialização. Os outros scripts, carregados antes pelo
   index.html (scripts clássicos, que compartilham o escopo global):
     session.js  estado da medição e configuração confirmada
     serial.js   porta WebSerial e comandos com #ACK/#ERR
     parser.js   frames binários e linhas "#" do dispositivo
     charts.js   gráficos */

"use strict";

const $ = (id) => document.getElementById(id);
const fmtUs = (ns) => (ns === undefined || ns === null) ? "—"
                      : Report.num(ns / 1000, Math.abs(ns) < 100000 ? 2 : 1) + " µs";

/* ============================ tema claro/escuro ============================ */
function readTheme() {
  try { return localStorage.getItem("theme") === "light" ? "light" : "dark"; }
  catch { return "dark"; }
}

function applyTheme(next) {
  const light = next === "light";
  if (light) document.documentElement.dataset.theme = "light";
  else delete document.documentElement.dataset.theme;
  const btn = $("btn-theme");
  if (btn) btn.textContent = light ? "🌙" : "☀️";   /* glifo = estado destino */
  try { localStorage.setItem("theme", light ? "light" : "dark"); } catch {}
  redraw();
}

/* ============================ log ============================ */
function logLine(cls, text) {
  const ul = $("event-log");
  const li = document.createElement("li");
  li.className = cls;
  li.textContent = text;
  ul.prepend(li);
  while (ul.children.length > 80) ul.lastChild.remove();
}

const log = { m: (t) => logLine("m", t), t: (t) => logLine("t", t), e: (t) => logLine("e", t) };

/* ============================ estatísticas na tela ============================ */
function fmtClock(ms) {
  const s = ms / 1000;
  return s < 90 ? Report.num(s, 1) + " " + I18N.t("unit.s") : Report.num(s / 60, 1) + " " + I18N.t("unit.min");
}

function refreshStats() {
  const modeArr = viewSamples(DATA, currentMode());
  const st = statsCached(modeArr);
  $("st-last").textContent  = modeArr.length ? fmtUs(modeArr[modeArr.length - 1].lat) : "—";
  $("st-avg").textContent   = st ? fmtUs(st.mean) : "—";
  $("st-minmax").textContent = st ? fmtUs(st.min) + " / " + fmtUs(st.max) : "—";
  for (const p of ["p50", "p95", "p99"]) $("st-" + p).textContent = st ? fmtUs(st[p]) : "—";
  $("st-std").textContent   = st ? fmtUs(st.std) : "—";
  $("st-count").textContent = runTarget ? DATA[targetAxis()].length + " / " + runTarget : (st ? st.n : 0);
  const el = elapsedNow();
  $("st-elapsed").textContent = el ? fmtClock(el) : "0 s";
  $("st-seq").textContent   = stCounters.total;
  $("st-timouts").textContent = stCounters.timeouts + " / " + stCounters.drops;
  $("st-devloss").textContent = (devInfo.bounce || 0) + " / " + devLoss(devInfo);
  $("st-detail").textContent = devInfo.det_on ? devInfo.det_ok + " / " + devInfo.det_lost : "\u2014";
  showDataWarnings();
}

/* Avisos que mudam a leitura do resultado (borda perdida, corte), na tela. */
function dataWarnings() {
  const w = devLoss(devInfo) > 0 ? [I18N.t("rep.lossAlert")] : [];
  for (const [axis, mode] of [["click", "cfg.mode.c"], ["motion", "cfg.mode.m"], ["hold", "cfg.mode.h"]]) {
    const n = stCounters["cut_" + axis];
    if (n) w.push(I18N.t(mode) + ": " + I18N.t("rep.cut", { n }));
  }
  if (stCounters.guessed) w.push(I18N.t("rep.guessed", { n: stCounters.guessed }));
  return w;
}

function showDataWarnings() {
  const box = $("data-warn"), w = dataWarnings();
  box.textContent = w.map((x) => "\u26a0 " + x).join("  \u00b7  ");
  box.classList.toggle("hidden", !w.length);
}

/* ============================ configuração da tela ============================ */
/* O que a tela mostra: o eixo, ou no modo h a métrica escolhida (F4). */
function currentMode() {
  const m = $("cfg-mode").value;
  if (m === "h") return HOLD_FIELD[$("cfg-metric").value] ? $("cfg-metric").value : "hold_t1";
  return m === "m" ? "motion" : "click";
}

/* Tempo máximo de um pressionamento (modo h): ms na tela, 10 ms a 4 s; µs no CONF. */
const holdMaxUs = () => {
  const v = Number($("cfg-holdmax").value);
  return Math.round(Math.min(4000, Math.max(10, Number.isFinite(v) && v > 0 ? v : 2000)) * 1000);
};

/* 100 µs a 4 s: o lat_ns do frame é u32 e satura em 4,29 s (CONF_TIMEOUT_MAX_US). */
function timeoutUs() {
  return Math.min(4000000, Math.max(100, Math.round(Number($("cfg-timeout").value) || 100000)));
}

const confLine = () =>
  `CONF ${$("cfg-t0pull").value} ${$("cfg-edge").value} ${$("cfg-mode").value} ${holdoffUs()} ${timeoutUs()}` +
  ` ${msFieldUs("cfg-rest")} ${msFieldUs("cfg-quiet")} ${holdMaxUs()}`;

async function applyConf() {
  const cfg = parseAckConf(await command(confLine(), "CONF"));
  if (!cfg) throw new Error(I18N.t("log.noReply", { cmd: "CONF" }));
  return deviceCfg;                 /* rxOnReply já guardou; pode haver um ACK mais novo */
}

/* Guarda a medição atual como sessão, limpa e envia START. A limpeza vem antes
   do START para nenhuma amostra nova cair no meio dela. A sessão nova leva a
   configuração que o dispositivo confirmou. Lança em #ERR ou sem resposta. */
async function openSession() {
  const before = currentSession.id;
  archiveSession();
  /* "O que foi medido" estava na medição atual: passa para a nova */
  if (currentSession.id !== before && Number($("meta-sess").value) === before) $("meta-sess").value = "";
  clearData();
  renderMetaForm(sessionList());
  sessionCfg = deviceCfg;
  rxOpen = false;                     /* até o ACK, todo frame é da sessão anterior; */
  rxAwaitStart = true;                /* o ACK reabre (rxOnReply, no parser) */
  runTarget = targetSamples();
  try { await command("START", "START"); }
  catch (e) {
    /* Sem ACK o app considera a medição parada. O Pico pode ter começado (ACK
       atrasado): o STOP deixa os dois de acordo. */
    rxAwaitStart = false;
    stopClock();
    if (writer) sendLine("STOP").catch(() => {});
    throw e;
  }
  startedAt = Date.now();
  elapsedFinal = 0;
  running = true;
}

/* START: envia CONF, espera o ACK e abre uma sessão. Nada é descartado, então
   não há o que confirmar. */
let opening = 0;           // START ou Aplicar em andamento (rxOnReply consulta)
async function startMeasurement() {
  opening++;
  try {
    await applyConf();
    await openSession();
  } catch (e) {
    log.e(e.message);
    redraw();
    return;
  } finally { opening--; }
  renderSessions();
  redraw();
}

/* Aplicar: com a medição rodando, o dispositivo passa a medir com a configuração
   nova na hora. Se ela for diferente, a medição atual vira sessão e outra começa
   (mesmo caminho do START): uma sessão só tem amostras de uma configuração.
   Configuração igual não muda nada. */
async function applyConfButton() {
  opening++;
  try {
    const cfg = await applyConf();
    if (running && !sameCfg(cfg, sessionCfg)) { await openSession(); renderSessions(); }
  } catch (e) {
    log.e(e.message);
  } finally { opening--; }
  redraw();
}

/* O #ACK CONF de uma configuração diferente chegou depois do tempo de espera, com
   a medição rodando (chamado pelo parser): o Pico já mede com ela, então abre a
   sessão nova, como o Aplicar faria. */
async function lateConf() {
  opening++;
  try { await openSession(); renderSessions(); }
  catch (e) { log.e(e.message); }
  finally { opening--; }
  redraw();
}

/* STOP: espera o ACK (o parser fecha a entrada de frames nele) e pede um STAT
   final para os contadores. Sem resposta, para do mesmo jeito e avisa: o
   pedido do usuário foi parar. O command() vem antes de qualquer await para a
   espera estar registrada quando o ACK chegar. */
async function stopMeasurement() {
  const reply = command("STOP", "STOP");
  try { await reply; }
  catch (e) { rxOpen = false; log.e(e.message); }
  stopClock();
  redraw();
  if (!writer) return;
  try { await sendLine("STAT"); }
  catch (e) { log.e(I18N.t("log.noReply", { cmd: "STAT" }) + " " + e); }
}

/* D4: campo "parar após N amostras". Vazio, inválido ou negativo = sem limite. */
function targetSamples() {
  const v = Math.floor(Number($("cfg-target").value));
  return Number.isFinite(v) && v > 0 ? Math.min(v, MAX_SAMPLES) : 0;
}

/* Chamado pelo parser na amostra N. Fecha a entrada na hora: os frames que
   vierem na mesma leitura ficam de fora e a sessão tem N amostras exatas. */
function targetReached() {
  if (!running) return;
  rxOpen = false;
  log.m(I18N.t("log.autoStop", { n: runTarget }));
  stopMeasurement();
}

/* ============================ sessões ============================ */
const esc = (s) => String(s).replace(/[&<>"']/g,
  (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const axisOf = (s) => (s.cfg && s.cfg.mode === "m" ? "motion" : s.cfg && s.cfg.mode === "h" ? "hold_t1" : "click");
const axisName = (axis) => I18N.t(axis === "motion" ? "cfg.mode.m" : HOLD_FIELD[axis] ? "metric." + axis : "cfg.mode.c");
const COMPARE_LABEL = { n: "rep.samples", min: "rep.min", p50: "rep.p50", mean: "rep.mean",
                        p95: "rep.p95", p99: "rep.p99", max: "rep.max", std: "rep.std" };

function fmtTime(ms) {
  if (!ms) return "\u2014";
  try { return new Date(ms).toLocaleTimeString(I18N.lang); } catch { return new Date(ms).toISOString(); }
}

/* Mantém a escolha do usuário se ela ainda existe; senão, a padrão. */
function fillSelect(sel, list, fallback) {
  const keep = Number(sel.value);
  const ids = list.map((s) => s.id);
  sel.innerHTML = list.map((s) => `<option value="${s.id}">${esc(sessionName(s))}` +
    (s.current ? " " + esc(I18N.t("sess.current")) : "") + "</option>").join("");
  sel.value = String(ids.includes(keep) ? keep : fallback);
}

function renderSessions() {
  const list = sessionList();
  $("sess-rows").innerHTML = list.slice().reverse().map((s) => {
    const axis = axisOf(s), st = statsCached(viewSamples(s.data, axis));
    const n = s.data.click.length + s.data.motion.length + (s.data.hold ? s.data.hold.length : 0);
    return `<tr><td><input class="sess-name" data-id="${s.id}" maxlength="40" value="${esc(sessionName(s))}" />` +
      (s.current ? ` <span class="note">${esc(I18N.t("sess.current"))}</span>` : "") + "</td>" +
      `<td>${s.meta && s.meta.mouse ? esc(s.meta.mouse) : "\u2014"}</td>` +
      `<td>${esc(fmtTime(s.startedAt))}</td><td>${esc(axisName(axis))}</td>` +
      `<td>${n}</td><td>${st ? esc(fmtUs(st.p50)) : "\u2014"}</td></tr>`;
  }).join("");

  renderMetaForm(list);
  fillSelect($("io-sess"), list, list.length > 1 ? list[list.length - 2].id : list[0].id);

  const a = $("cmp-a"), b = $("cmp-b");
  const prev = list.length > 1 ? list[list.length - 2].id : list[0].id;
  fillSelect(a, list, prev);
  fillSelect(b, list, list[list.length - 1].id);
  const axis = ["motion", ...HOLD_METRICS].includes($("cmp-axis").value) ? $("cmp-axis").value : "click";
  const fmt = (key, v) => (v === null ? "\u2014" : key === "n" ? String(v) : fmtUs(v));
  const fmtDelta = (key, d) => (d === null ? "\u2014" : (d > 0 ? "+" : d < 0 ? "\u2212" : "") +
    (key === "n" ? String(Math.abs(d)) : fmtUs(Math.abs(d))));
  const group = Boolean($("cmp-group").checked), floorNs = floorUs() * 1000;
  const v = compareVerdict(Number(a.value), Number(b.value), axis, { group, floorNs });
  const ga = v ? v.idsA : Number(a.value), gb = v ? v.idsB : Number(b.value);
  $("cmp-rows").innerHTML = compareSessions(ga, gb, axis).map((r) =>
    `<tr><th>${esc(I18N.t(COMPARE_LABEL[r.key]))}</th><td>${esc(fmt(r.key, r.a))}</td>` +
    `<td>${esc(fmt(r.key, r.b))}</td><td>${esc(fmtDelta(r.key, r.delta))}</td></tr>`).join("");
  showVerdict(v, floorNs, axis);
}

/* D1: veredito da comparação e o aviso que muda a leitura dele. */
const signedUs = (ns) => (ns > 0 ? "+" : ns < 0 ? "\u2212" : "") + fmtUs(Math.abs(ns));
let lastVerdict = null;
function showVerdict(v, floorNs, axis) {
  lastVerdict = v;
  const warn = $("cmp-warn");
  if (!v) {
    $("cmp-verdict").textContent = "";
    warn.textContent = ""; warn.classList.add("hidden");
    return;
  }
  /* uma duração menor não é um dispositivo mais rápido */
  const dur = axis === "hold_t1" || axis === "hold_t0";
  const word = v.verdict === "a" ? I18N.t(dur ? "cmp.aShorter" : "cmp.aFaster")
    : v.verdict === "b" ? I18N.t(dur ? "cmp.bShorter" : "cmp.bFaster")
    : v.byFloor ? I18N.t("cmp.tieFloor", { f: fmtUs(floorNs) }) : I18N.t("cmp.tie");
  $("cmp-verdict").textContent =
    I18N.t("cmp.verdict", { d: signedUs(v.diff), lo: signedUs(v.lo), hi: signedUs(v.hi), v: word }) +
    " \u00b7 " + I18N.t("cmp.groups", { a: v.sessionsA, b: v.sessionsB });
  const msg = v.single ? I18N.t("cmp.single") : Math.min(v.sessionsA, v.sessionsB) < 10 ? I18N.t("cmp.few") : "";
  warn.textContent = msg;
  warn.classList.toggle("hidden", !msg);
}

/* Piso em µs (campo cmp-floor); inválido ou negativo = 0. */
function floorUs() {
  const v = Number($("cmp-floor").value);
  return Number.isFinite(v) && v > 0 ? v : 0;
}

/* "Usar |B − A| como piso": a diferença da comparação na tela, em µs (0,1). */
function useFloor() {
  if (!lastVerdict) return;
  $("cmp-floor").value = String(Math.round(Math.abs(lastVerdict.diff) / 100) / 10);
  renderSessions();
}

/* "O que foi medido" (D3): os campos da sessão escolhida em #meta-sess (a atual
   por padrão). Um campo em edição não é sobrescrito. */
function renderMetaForm(list) {
  const sel = $("meta-sess");
  fillSelect(sel, list, currentSession.id);
  const s = list.find((x) => x.id === Number(sel.value));
  const f = document.activeElement;
  for (const k of Report.META_KEYS) {
    const inp = $("meta-" + k);
    if (inp && inp !== f) inp.value = (s && s.meta && s.meta[k]) || "";
  }
}

/* Re-render periódico (p50 e contagem da sessão atual mudam ao vivo), mas não
   enquanto alguém digita um nome: o innerHTML apagaria o campo. */
let lastSessRender = 0;
function maybeRenderSessions() {
  const now = Date.now();
  if (now - lastSessRender < 1000) return;
  const f = document.activeElement;
  if (f && f.classList && (f.classList.contains("sess-name") || f.id === "meta-sess")) return;
  lastSessRender = now;
  renderSessions();
}

function bindSessions() {
  $("sess-rows").addEventListener("change", (e) => {
    const id = e.target && e.target.dataset ? Number(e.target.dataset.id) : 0;
    if (!id) return;
    renameSession(id, e.target.value);
    renderSessions();
  });
  ["cmp-a", "cmp-b", "cmp-axis", "meta-sess", "cmp-group", "cmp-floor"]
    .forEach((id) => $(id).addEventListener("change", renderSessions));
  $("btn-floor").onclick = useFloor;
  for (const k of Report.META_KEYS) {
    $("meta-" + k).addEventListener("change", (e) => {
      setSessionMeta(Number($("meta-sess").value), k, e.target.value);
      renderSessions();
    });
  }

  /* D2: exportar, importar, apagar */
  const ioId = () => Number($("io-sess").value);
  $("btn-sess-export").onclick = () => {
    const s = findSession(ioId());
    if (!s) return;
    const name = (s.name || "").replace(/[^\w.-]+/g, "_").slice(0, 40);
    download(blob(sessionJson(s.id), "application/json"),
             `${I18N.t("exp.csvName")}${name ? "_" + name : ""}_${ts()}.json`, "application/json");
  };
  $("btn-sess-export-all").onclick = () =>
    download(blob(allSessionsJson(), "application/json"), `${I18N.t("exp.csvName")}_sessions_${ts()}.json`,
             "application/json");
  $("btn-sess-import").onclick = () => $("sess-import").click();
  $("sess-import").addEventListener("change", async (e) => {
    const f = e.target.files && e.target.files[0];
    e.target.value = "";
    if (!f) return;
    if (f.size > IMPORT_MAX_BYTES) { log.e(I18N.t("log.importBig", { mb: Math.round(f.size / 1048576) })); return; }
    try { importSessionsText(await f.text()); }
    catch (err) { log.e(I18N.t("log.importBad")); }
    renderSessions();
  });
  const ask = (msg) => (typeof confirm === "function" ? confirm(msg) : true);
  $("btn-sess-delete").onclick = () => {
    const s = findSession(ioId());
    if (!s || s.current) { log.e(I18N.t("sess.noDeleteCurrent")); return; }
    if (ask(I18N.t("sess.confirmDelete", { name: sessionName(s) }))) { deleteSession(s.id); renderSessions(); }
  };
  $("btn-sess-forget").onclick = () => {
    if (sessions.length && ask(I18N.t("sess.confirmForget"))) { forgetSessions(); renderSessions(); }
  };
}

/* D2: onde as sessões guardadas ficam. */
function showStore() {
  const el = $("sess-store");
  el.textContent = I18N.t(Store.ok ? "sess.storeOn" : "sess.storeOff");
  el.className = Store.ok ? "note" : "warn";
}

/* ============================ UI ============================ */
function setUi(on) {
  $("btn-disconnect").disabled = !on;
  $("btn-apply").disabled = !on;
  $("btn-start").disabled = !on;
  $("btn-stop").disabled = !on;
  $("btn-stat").disabled = !on;
  $("btn-reset").disabled = !on;
  /* setUi também redesenha (idioma, sessões): só a desconexão encerra o autoteste */
  if (!on) selftestDone();
  $("btn-selftest").disabled = !on || selftestTimer !== null;
  const anyData = hasData(DATA);
  EXPORT_KINDS.forEach((kind) => {
    const btn = $("btn-export-" + kind);
    if (btn) btn.disabled = !anyData;
  });
  $("btn-clear").disabled = !anyData;
  const st = $("conn-state");
  st.className = "state " + (on ? "ok" : "idle");
  st.textContent = on ? I18N.t("conn.stateOk") : I18N.t("conn.stateIdle");
  $("live-dot").classList.toggle("on", on);
}

/* ============================ presets de config ============================ */
/* mode: null = preserva o eixo atual. holdoff em ms (a UI usa ms, o firmware µs). */
const PRESETS = {
  fita:    { t0pull: "up", edge: "f", mode: "c", holdoff: 200 },
  key:     { t0pull: "up", edge: "f", mode: "h", holdoff: 10 },
  optical: { t0pull: "f",  edge: "f", mode: null, holdoff: 200 },
  gx:      { t0pull: "f",  edge: "r", mode: "c", holdoff: 200 },
};

const holdoffMs = () => Math.min(1000, Math.max(0, Number($("cfg-holdoff").value) || 0));
const holdoffUs = () => Math.min(1000000, Math.round(holdoffMs() * 1000));
/* Repouso do T0 e silêncio de T1: ms na tela, 0..1000; µs no CONF. */
const msFieldUs = (id) => Math.round(Math.min(1000, Math.max(0, Number($(id).value) || 0)) * 1000);

function applyPreset(key) {
  const p = PRESETS[key];
  if (!p) return;
  $("cfg-t0pull").value = p.t0pull;
  $("cfg-edge").value = p.edge;
  if (p.mode) $("cfg-mode").value = p.mode;
  if ($("cfg-mode").value !== "h") { holdoffBefore = null; $("cfg-holdoff").value = p.holdoff; }
  else {
    /* no modo h vale sempre o holdoff de tecla; o de clique fica para a volta */
    const click = p.holdoff > HOLD_HOLDOFF_MAX ? p.holdoff : holdoffMs() > HOLD_HOLDOFF_MAX ? holdoffMs() : null;
    if (click !== null) holdoffBefore = click;
    $("cfg-holdoff").value = PRESETS.key.holdoff;
  }
  holdUi();
  cfgNote();
}

function matchPreset() {
  const pull = $("cfg-t0pull").value, edge = $("cfg-edge").value, mode = $("cfg-mode").value;
  const ho = holdoffMs();
  for (const [key, p] of Object.entries(PRESETS)) {
    const want = mode === "h" ? PRESETS.key.holdoff : p.holdoff;
    if (p.t0pull === pull && p.edge === edge && want === ho && (!p.mode || p.mode === mode)) return key;
  }
  return "";
}

function cfgNote() {
  const pull = $("cfg-t0pull").value;
  const edge = $("cfg-edge").value;
  $("cfg-note").textContent =
    I18N.t(pull === "up" && edge === "f" ? "note.upFall" : "note.ok");

  const key = matchPreset();
  $("cfg-preset").value = key;
  const pnote = $("cfg-preset-note");
  pnote.textContent = key ? I18N.t(`cfg.preset.note.${key}`) : "";
  pnote.classList.toggle("hidden", !key);
}

/* RESET: o firmware para, zera os contadores e volta ao CFG_DEFAULT. Depois do
   ACK a tela recebe o mesmo padrão, para tela e dispositivo concordarem.
   As amostras ficam no app: podem ainda não ter sido exportadas. */
async function resetDevice() {
  try { await command("RESET", "RESET"); }
  catch (e) { log.e(e.message); return; }
  stopClock();
  $("cfg-t0pull").value = FW_DEFAULT.t0pull;
  $("cfg-edge").value = FW_DEFAULT.edge;
  $("cfg-mode").value = FW_DEFAULT.mode;
  $("cfg-holdoff").value = FW_DEFAULT.holdoff_ms;
  holdoffBefore = null;
  $("cfg-timeout").value = FW_DEFAULT.timeout_us;
  $("cfg-rest").value = FW_DEFAULT.rest_ms;
  $("cfg-quiet").value = FW_DEFAULT.quiet_ms;
  $("cfg-holdmax").value = FW_DEFAULT.hold_timeout_ms;
  holdUi();
  deviceCfg = FW_DEFAULT;
  cfgNote();
  log.m(I18N.t("log.resetDone"));
  redraw();
}

/* Modo h (F4): a métrica e o tempo máximo só aparecem nele; o filtro de
   movimento (F3), só fora dele. */
function holdUi() {
  const h = $("cfg-mode").value === "h";
  for (const id of ["cfg-metric-wrap", "cfg-holdmax-wrap", "hold-note"]) $(id).classList.toggle("hidden", !h);
  for (const id of ["flt-wrap"]) $(id).classList.toggle("hidden", h);
}

/* No modo h o holdoff faz o debounce da soltura: os 200 ms do clique engoliriam
   todo toque curto. Ao entrar nele um holdoff grande vira o do preset de tecla;
   ao sair, volta o que estava. */
const HOLD_HOLDOFF_MAX = 50;     // ms
let holdoffBefore = null;
function onModeChange() {
  const f = $("cfg-holdoff");
  if ($("cfg-mode").value === "h") {
    if (holdoffMs() > HOLD_HOLDOFF_MAX) { holdoffBefore = f.value; f.value = PRESETS.key.holdoff; }
  } else if (holdoffBefore !== null) {
    if (holdoffMs() === PRESETS.key.holdoff) f.value = holdoffBefore;
    holdoffBefore = null;
  }
  holdUi();
  cfgNote();
  lastRedraw = 0;
  redraw();
}

/* ============================ autoteste (F1) ============================ */
/* O Pico gera SELFTEST_N pares T0 -> T1 com atraso exato (PIO1, GP6/GP7) e
   mede pelo caminho normal. O ACK sai na hora; o resultado (#SELFTEST ...) vem
   quando o teste acaba. Nenhum frame vai para a sessão. */
const SELFTEST_N = 500;
const SELFTEST_DELAY_US = 100;
/* selftest.h: atraso + ST_HOLD_US + ST_GAP_US por par, ST_SETTLE_US antes */
const SELFTEST_MS = 5 + SELFTEST_N * (SELFTEST_DELAY_US + 1000 + 4000) / 1000;
let selftestExtraMs = 3000;        // margem sobre a duração prevista
let selftestTimer = null;

function selftestDone() {
  clearTimeout(selftestTimer);
  selftestTimer = null;
  $("btn-selftest").disabled = !writer;
}

async function runSelftest() {
  if (running) { log.e(I18N.t("log.selftestBusy")); return; }
  $("btn-selftest").disabled = true;
  try { await command(`SELFTEST ${SELFTEST_N} ${SELFTEST_DELAY_US}`, "SELFTEST"); }
  catch (e) { log.e(e.message); selftestDone(); return; }
  log.m(I18N.t("log.selftestRun"));
  clearTimeout(selftestTimer);
  selftestTimer = setTimeout(() => { log.e(I18N.t("log.selftestNoResult")); selftestDone(); },
                             SELFTEST_MS + selftestExtraMs);
}

/* "#SELFTEST ok n=500/500 esperado_ns=... min_ns=... max_ns=... ..." ou
   "#SELFTEST falhou motivo=<m> ...". A linha crua já foi para o log. */
function selftestResult(t) {
  selftestDone();
  const kv = {};
  for (const m of t.matchAll(/(\w+)=(\S+)/g)) kv[m[1]] = m[2];
  const us = (k) => Report.num(Number(kv[k]) / 1000, 3);
  if (/^#SELFTEST ok\b/.test(t)) {
    log.m(`${I18N.t("log.selftestOk")}: n=${kv.n} · ${us("esperado_ns")} µs · min ${us("min_ns")} · max ${us("max_ns")} µs`);
    return;
  }
  const key = "selftest.why." + kv.motivo;
  const why = I18N.t(key);
  log.e(`${I18N.t("log.selftestFail")} (${kv.motivo || "?"})` + (why !== key ? ": " + why : ""));
}

/* ============================ zoom do pinout ============================ */
const PIN_MIN_SCALE = 1;
const PIN_MAX_SCALE = 6;
let pinScale = 1;
let pinBaseWidth = 0;
let pinClone = null;
let pinPrevFocus = null;

function pinSetScale(next, clientX, clientY) {
  const vp = $("pinout-viewport");
  if (!pinClone || !vp) return;
  next = Math.min(PIN_MAX_SCALE, Math.max(PIN_MIN_SCALE, next));
  if (Math.abs(next - pinScale) < 0.001) return;

  const rect = vp.getBoundingClientRect ? vp.getBoundingClientRect() : { left: 0, top: 0 };
  const anchorX = typeof clientX === "number" ? clientX - rect.left : vp.clientWidth / 2;
  const anchorY = typeof clientY === "number" ? clientY - rect.top : vp.clientHeight / 2;
  const contentX = vp.scrollLeft + anchorX;
  const contentY = vp.scrollTop + anchorY;

  const prev = pinScale;
  pinScale = next;
  pinClone.style.width = Math.round(pinBaseWidth * pinScale) + "px";

  const ratio = pinScale / prev;
  vp.scrollLeft = contentX * ratio - anchorX;
  vp.scrollTop = contentY * ratio - anchorY;

  const level = $("pin-zoom-level");
  if (level) level.textContent = Math.round(pinScale * 100) + "%";
}

function pinReset() {
  const vp = $("pinout-viewport");
  if (!vp) return;
  pinBaseWidth = Math.max(320, vp.clientWidth - 32);
  pinScale = 1;
  if (pinClone) pinClone.style.width = pinBaseWidth + "px";
  vp.scrollLeft = 0;
  vp.scrollTop = 0;
  const level = $("pin-zoom-level");
  if (level) level.textContent = "100%";
}

function pinOpen() {
  const src = $("pin-svg");
  const modal = $("pinout-modal");
  const vp = $("pinout-viewport");
  if (!src || !modal || !vp || typeof src.cloneNode !== "function") return;

  while (vp.firstChild) vp.removeChild(vp.firstChild);
  pinClone = src.cloneNode(true);
  pinClone.removeAttribute("id");
  pinClone.removeAttribute("data-i18n-attr");
  vp.appendChild(pinClone);

  pinPrevFocus = document.activeElement || null;
  modal.classList.remove("hidden");
  if (document.body) document.body.classList.add("pinout-lock");

  pinBaseWidth = Math.max(320, vp.clientWidth - 32);
  pinScale = 1;
  pinClone.style.width = pinBaseWidth + "px";
  vp.scrollLeft = 0;
  vp.scrollTop = 0;
  const level = $("pin-zoom-level");
  if (level) level.textContent = "100%";
  const close = $("pin-close");
  if (close && close.focus) close.focus();
}

function pinClose() {
  const modal = $("pinout-modal");
  const vp = $("pinout-viewport");
  if (!modal) return;
  modal.classList.add("hidden");
  if (document.body) document.body.classList.remove("pinout-lock");
  if (vp) while (vp.firstChild) vp.removeChild(vp.firstChild);
  pinClone = null;
  if (pinPrevFocus && pinPrevFocus.focus) pinPrevFocus.focus();
  pinPrevFocus = null;
}

function bindPinoutZoom() {
  const src = $("pin-svg");
  const openBtn = $("btn-pin-zoom");
  const modal = $("pinout-modal");
  const vp = $("pinout-viewport");
  if (!src || !openBtn || !modal || !vp) return;

  const open = (e) => { if (e) e.preventDefault(); pinOpen(); };
  src.addEventListener("click", open);
  openBtn.addEventListener("click", open);

  $("pin-zoom-in").addEventListener("click", () => pinSetScale(pinScale * 1.35));
  $("pin-zoom-out").addEventListener("click", () => pinSetScale(pinScale / 1.35));
  $("pin-zoom-reset").addEventListener("click", pinReset);
  $("pin-close").addEventListener("click", pinClose);
  modal.addEventListener("click", (e) => { if (e.target === modal) pinClose(); });

  vp.addEventListener("wheel", (e) => {
    if (!pinClone) return;
    e.preventDefault();
    pinSetScale(pinScale * (e.deltaY < 0 ? 1.2 : 1 / 1.2), e.clientX, e.clientY);
  }, { passive: false });

  vp.addEventListener("dblclick", (e) => {
    if (!pinClone) return;
    pinSetScale(pinScale < 2 ? 2.5 : 1, e.clientX, e.clientY);
  });

  let drag = null;
  vp.addEventListener("pointerdown", (e) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    drag = { x: e.clientX, y: e.clientY, left: vp.scrollLeft, top: vp.scrollTop };
    vp.classList.add("dragging");
    if (vp.setPointerCapture) vp.setPointerCapture(e.pointerId);
  });
  vp.addEventListener("pointermove", (e) => {
    if (!drag) return;
    vp.scrollLeft = drag.left - (e.clientX - drag.x);
    vp.scrollTop = drag.top - (e.clientY - drag.y);
  });
  const endDrag = () => { drag = null; vp.classList.remove("dragging"); };
  vp.addEventListener("pointerup", endDrag);
  vp.addEventListener("pointercancel", endDrag);

  document.addEventListener("keydown", (e) => {
    if (modal.classList.contains("hidden")) return;
    if (e.key === "Escape") { e.preventDefault(); pinClose(); }
    else if (e.key === "+" || e.key === "=") { e.preventDefault(); pinSetScale(pinScale * 1.35); }
    else if (e.key === "-" || e.key === "_") { e.preventDefault(); pinSetScale(pinScale / 1.35); }
  });

  window.addEventListener("resize", () => {
    if (modal.classList.contains("hidden")) return;
    pinBaseWidth = Math.max(320, vp.clientWidth - 32);
    if (pinClone) pinClone.style.width = Math.round(pinBaseWidth * pinScale) + "px";
  });
}

/* ============================ eventos UI ============================ */
function bindUI() {
  bindSessions();
  bindPinoutZoom();
  $("btn-connect").onclick = connect;
  $("btn-disconnect").onclick = disconnect;
  $("btn-theme").onclick = () =>
    applyTheme(document.documentElement.dataset.theme === "light" ? "dark" : "light");

  $("btn-apply").onclick = applyConfButton;
  $("btn-start").onclick = startMeasurement;
  $("btn-stop").onclick  = stopMeasurement;
  $("btn-stat").onclick  = async () => {
    logNextStat = true;
    try { await sendLine("STAT"); }
    catch (e) { logNextStat = false; log.e(I18N.t("log.noReply", { cmd: "STAT" }) + " " + e); }
  };
  $("btn-reset").onclick = resetDevice;
  $("btn-selftest").onclick = runSelftest;
  $("cfg-mode").addEventListener("change", onModeChange);
  $("cfg-metric").addEventListener("change", () => { lastRedraw = 0; redraw(); });
  const onFilter = () => { setMotionFilter($("flt-min").value, $("flt-max").value); lastRedraw = 0; redraw(); };
  $("flt-min").addEventListener("change", onFilter);
  $("flt-max").addEventListener("change", onFilter);

  $("cfg-preset").addEventListener("change", (e) => {
    if (e.target.value) applyPreset(e.target.value);
  });
  ["cfg-t0pull", "cfg-edge", "cfg-mode", "cfg-holdoff", "cfg-timeout"].forEach(
    (id) => $(id).addEventListener("change", cfgNote));
  cfgNote();

  EXPORT_KINDS.forEach((kind) => {
    const btn = $("btn-export-" + kind);
    if (btn) btn.onclick = () => exportReport(kind);
  });
  $("cfg-target").addEventListener("change", () => {
    runTarget = targetSamples();
    if (running && runTarget && DATA[targetAxis()].length >= runTarget) targetReached();
    refreshStats();
  });
  $("btn-clear").onclick = () => {
    clearData();
    if (running) startedAt = Date.now();          /* segue medindo, a partir de zero */
    else { sessionCfg = null; elapsedFinal = 0; startedAt = 0; }
    setUi(Boolean(port)); renderSessions(); redraw();
  };

  // redraw em intervalos curtos para acompanhar tráfego alto
  setInterval(redraw, 250);

  // re-traduz conteúdo dinâmico ao trocar o idioma
  window.addEventListener("i18n:change", () => {
    cfgNote();
    renderSessions();
    if (Store.ok !== null) showStore();
    setUi(Boolean(port));
    if (!("serial" in navigator)) $("conn-hint").textContent = I18N.t("ws.notAvail");
  });
}

/* ============================ export ============================ */
const EXPORT_KINDS = ["txt", "csv", "md", "json"];

function exportReport(kind) {
  const out = Report.build(reportContext());
  const type = out.mime[kind];
  download(blob(out[kind], type), `${I18N.t("exp.csvName")}_${ts()}.${out.ext[kind]}`, type);
}

function readConfig() {
  return {
    t0pull: $("cfg-t0pull").value, edge: $("cfg-edge").value,
    mode: $("cfg-mode").value, holdoff_ms: holdoffMs(), holdoff_us: holdoffUs(),
    timeout_us: timeoutUs(),
    rest_ms: msFieldUs("cfg-rest") / 1000, rest_us: msFieldUs("cfg-rest"),
    quiet_ms: msFieldUs("cfg-quiet") / 1000, quiet_us: msFieldUs("cfg-quiet"),
    hold_timeout_ms: holdMaxUs() / 1000, hold_timeout_us: holdMaxUs()
  };
}

function blob(s, type) { return new Blob([s], { type }); }
function ts() { return new Date().toISOString().replace(/[:.]/g, "-"); }
function download(b, name, type) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(b); a.download = name; a.click();
  URL.revokeObjectURL(a.href);
}

/* ============================ redraw ============================ */
let lastRedraw = 0;
function redraw() {
  const now = Date.now();
  if (now - lastRedraw < 120) return;
  lastRedraw = now;
  refreshStats();
  drawScatter();
  drawHistogram();
  maybeRenderSessions();
  setUi(Boolean(port));
}

/* ============================ init ============================ */
if (!("serial" in navigator)) {
  $("ws-warn").classList.remove("hidden");
  $("btn-connect").disabled = true;
  $("conn-hint").textContent = I18N.t("ws.notAvail");
}
applyTheme(readTheme());
bindUI();
holdUi();
redraw();
storeInit().then(() => { showStore(); renderSessions(); });
