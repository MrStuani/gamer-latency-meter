/* Medidor de Latência RP2350 — lado web (WebSerial, sem dependências). */

"use strict";

/* ============================ estado global ============================ */
const MAX_SAMPLES = 4000;          // amostras mantidas por modo
const DATA = { click: [], motion: [] };   // {seq, t0, t1, lat}

let port = null;
let reader = null;
let writer = null;
let rxBuf = new Uint8Array(0);
let running = false;
let startedAt = 0;
let elapsedFinal = 0;      // duração congelada no STOP/RESET/desconexão
let stCounters = { total: 0, timeouts: 0, drops: 0 };
let devInfo = { ver: null, hz: null, order: 0, stray: 0 };
let autoStatTimer = null;
let deviceCfg = null;      // última configuração confirmada pelo dispositivo (eco do #ACK CONF)
let sessionCfg = null;     // configuração confirmada da medição atual/última — vai para o relatório
let unsaved = false;       // há amostras recebidas desde a última exportação
let replyTimeoutMs = 1500; // espera por #ACK/#ERR de um comando
const waiters = [];        // comandos aguardando resposta, em ordem de envio
let logNextStat = false;   // o próximo #STAT responde ao botão STAT e vai para o log

const $ = (id) => document.getElementById(id);
const fmtUs = (ns) => (ns === undefined || ns === null) ? "—"
                      : Report.num(ns / 1000, ns < 100000 ? 2 : 1) + " µs";
const cssVar = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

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

/* ============================ estatísticas ============================ */
/* Duração: ao vivo durante a medição; depois dela, o valor congelado no fim. */
const elapsedNow = () => (running && startedAt ? Date.now() - startedAt : elapsedFinal);

function stopClock() {
  if (running && startedAt) elapsedFinal = Date.now() - startedAt;
  running = false;
}

function fmtClock(ms) {
  const s = ms / 1000;
  return s < 90 ? Report.num(s, 1) + " " + I18N.t("unit.s") : Report.num(s / 60, 1) + " " + I18N.t("unit.min");
}

function refreshStats() {
  const modeArr = DATA[currentMode()];
  const st = Report.statsOf(modeArr);
  $("st-last").textContent  = modeArr.length ? fmtUs(modeArr[modeArr.length - 1].lat) : "—";
  $("st-avg").textContent   = st ? fmtUs(st.mean) : "—";
  $("st-minmax").textContent = st ? fmtUs(st.min) + " / " + fmtUs(st.max) : "—";
  for (const p of ["p50", "p95", "p99"]) $("st-" + p).textContent = st ? fmtUs(st[p]) : "—";
  $("st-std").textContent   = st ? fmtUs(st.std) : "—";
  $("st-count").textContent = st ? st.n : 0;
  const el = elapsedNow();
  $("st-elapsed").textContent = el ? fmtClock(el) : "0 s";
  $("st-seq").textContent   = stCounters.total;
  $("st-timouts").textContent = stCounters.timeouts + " / " + stCounters.drops;
}

/* ============================ gráficos ============================ */
function drawScatter() {
  const cvs = $("chart-main");
  const ctx = cvs.getContext("2d");
  const W = cvs.width, H = cvs.height;
  ctx.clearRect(0, 0, W, H);

  const arr = DATA[currentMode()];
  const n = arr.length;
  if (!n) return;

  const use = arr.slice(-MAX_SAMPLES);
  let min = Infinity, max = -Infinity;
  for (const s of use) { if (s.lat < min) min = s.lat; if (s.lat > max) max = s.lat; }
  const span = (max - min) || 1;
  const padT = 8, padB = 22, padL = 48;

  // grid — mesma regra de unidade do relatório: µs abaixo de 1 ms, ms acima.
  // As casas decimais seguem o passo da grade, para rótulos vizinhos não saírem iguais.
  const u = Report.unitOf(max);
  const step = span / 4 / u.div;
  const digits = step >= 1 ? 0 : step >= 0.1 ? 1 : 2;
  ctx.strokeStyle = cssVar("--grid");
  ctx.fillStyle = cssVar("--mut");
  ctx.font = "10px monospace";
  for (let i = 0; i <= 4; i++) {
    const y = padT + (i / 4) * (H - padT - padB);
    ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(W - 6, y); ctx.stroke();
    const v = max - (i / 4) * span;
    ctx.fillText(Report.num(v / u.div, digits) + " " + u.label, 2, y + 3);
  }

  const xFor = (i) => padL + (i / Math.max(1, use.length - 1)) * (W - padL - 6);
  const yFor = (v) => padT + (1 - (v - min) / span) * (H - padT - padB);

  ctx.fillStyle = cssVar("--acc");
  ctx.beginPath();
  for (let i = 0; i < use.length; i++) {
    ctx.moveTo(xFor(i) + 1, yFor(use[i].lat));
    ctx.arc(xFor(i), yFor(use[i].lat), 1.6, 0, 6.2832);
  }
  ctx.fill();

  // média móvel
  ctx.strokeStyle = cssVar("--acc2");
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  const WINDOW = 64;
  for (let i = 0; i < use.length; i++) {
    let s = 0, c = 0;
    for (let j = Math.max(0, i - WINDOW); j <= i; j++) { s += use[j].lat; c++; }
    const mx = xFor(i), my = yFor(s / c);
    i === 0 ? ctx.moveTo(mx, my) : ctx.lineTo(mx, my);
  }
  ctx.stroke();
}

function drawHistogram() {
  const cvs = $("chart-hist");
  const ctx = cvs.getContext("2d");
  const W = cvs.width, H = cvs.height;
  ctx.clearRect(0, 0, W, H);

  const arr = DATA[currentMode()].slice(-256);
  const n = arr.length;
  if (!n) return;
  let min = Infinity, max = -Infinity;
  for (const s of arr) { if (s.lat < min) min = s.lat; if (s.lat > max) max = s.lat; }
  const span = (max - min) || 1;
  const BINS = 40;
  const counts = new Array(BINS).fill(0);
  for (const s of arr) counts[Math.min(BINS - 1, Math.floor(((s.lat - min) / span) * BINS))]++;
  const peak = Math.max(...counts);
  const bw = W / BINS;

  ctx.fillStyle = cssVar("--acc");
  for (let i = 0; i < BINS; i++) {
    const h = (counts[i] / peak) * (H - 24);
    ctx.fillRect(i * bw + 1, H - h, bw - 2, h);
  }
}

/* ============================ parser do stream ============================ */
function currentMode() { return $("cfg-mode").value === "m" ? "motion" : "click"; }

function handleFrame(f) {
  const mode = f.mode === 1 ? "motion" : "click";
  const seq  = f.seq;
  switch (f.type) {
    case 0: {
      DATA[mode].push({ seq, t0: f.t0, t1: f.t1, lat: f.lat });
      if (DATA[mode].length > MAX_SAMPLES) DATA[mode].splice(0, DATA[mode].length - MAX_SAMPLES);
      stCounters.total++;
      unsaved = true;   /* nunca muda running: só START/STOP decidem a medição */
      break;
    }
    case 1: stCounters.timeouts++; log.t(I18N.t("log.timeout", { seq, us: timeoutUs() })); break;
    case 2: log.e(I18N.t("log.order", { seq: seq })); break;
    case 3: stCounters.drops++;  log.t(I18N.t("log.dropped", { seq })); break;
  }
}

/* 100 µs a 4 s: o lat_ns do frame é u32 e satura em 4,29 s (CONF_TIMEOUT_MAX_US). */
function timeoutUs() {
  return Math.min(4000000, Math.max(100, Math.round(Number($("cfg-timeout").value) || 100000)));
}

function decodeText(chunk) {
  try { return new TextDecoder().decode(chunk).trim(); }
  catch { return ""; }
}

function handleText(t) {
  if (!t || !t.startsWith("#")) return;
  if (t.startsWith("#STAT")) {
    /* O STAT automático (a cada 2 s) só atualiza devInfo: no log ele expulsaria
       os eventos que importam. O pedido manual continua aparecendo. */
    parseStat(t);
    if (logNextStat) { logNextStat = false; log.m(t); }
    return;
  }
  if (t.startsWith("#VER")) {
    devInfo.ver = t.replace(/^#VER\s*/i, "").trim() || null;
    log.m(t);
    return;
  }
  (t.startsWith("#ERR") ? log.e : log.m)(t);
  settleReply(t);
}

/* ============================ comandos com resposta ============================ */
/* O firmware responde a cada linha, na ordem, com #ACK <cmd> ... ou #ERR ...;
   a resposta é casada com o comando mais antigo ainda pendente. */
function settleReply(t) {
  const w = waiters[0];
  if (!w) return;
  if (t.startsWith("#ACK " + w.cmd)) { dropWaiter(w); w.resolve(t); }
  else if (t.startsWith("#ERR")) { dropWaiter(w); w.reject(new Error(I18N.t("log.cmdErr", { cmd: w.cmd, msg: t }))); }
}

function dropWaiter(w) {
  clearTimeout(w.timer);
  const i = waiters.indexOf(w);
  if (i >= 0) waiters.splice(i, 1);
}

function rejectAllWaiters(msg) {
  while (waiters.length) { const w = waiters[0]; dropWaiter(w); w.reject(new Error(msg)); }
}

/* Envia uma linha e resolve com o texto do #ACK. Rejeita com #ERR ou sem resposta. */
async function command(line, cmd) {
  const reply = new Promise((resolve, reject) => {
    const w = { cmd, resolve, reject };
    w.timer = setTimeout(() => { dropWaiter(w); reject(new Error(I18N.t("log.noReply", { cmd }))); }, replyTimeoutMs);
    waiters.push(w);
  });
  if (!writer) rejectAllWaiters(I18N.t("log.noReply", { cmd }));
  else {
    try { await sendLine(line); }
    catch (e) { rejectAllWaiters(I18N.t("log.noReply", { cmd }) + " " + e); }
  }
  return reply;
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

const confLine = () =>
  `CONF ${$("cfg-t0pull").value} ${$("cfg-edge").value} ${$("cfg-mode").value} ${holdoffUs()} ${timeoutUs()}` +
  ` ${msFieldUs("cfg-rest")} ${msFieldUs("cfg-quiet")}`;

async function applyConf() {
  const cfg = parseAckConf(await command(confLine(), "CONF"));
  if (!cfg) throw new Error(I18N.t("log.noReply", { cmd: "CONF" }));
  deviceCfg = cfg;
  if (running) sessionCfg = cfg;
  return cfg;
}

function clearData() {
  DATA.click.length = 0; DATA.motion.length = 0;
  stCounters = { total: 0, timeouts: 0, drops: 0 };
  devInfo.order = 0; devInfo.stray = 0;
  unsaved = false;
}

/* START: confirma o descarte, envia CONF, espera o ACK, limpa e só então inicia.
   A limpeza vem antes do START para nenhuma amostra nova cair no meio dela. */
async function startMeasurement() {
  const hasData = DATA.click.length > 0 || DATA.motion.length > 0;
  if (unsaved && hasData && !confirm(I18N.t("confirm.discard"))) return;
  try {
    await applyConf();
    clearData();
    await command("START", "START");
  } catch (e) {
    log.e(e.message);
    redraw();
    return;
  }
  sessionCfg = deviceCfg;
  startedAt = Date.now();
  elapsedFinal = 0;
  running = true;
  redraw();
}

function parseStat(t) {
  const re = /(\w+)=(\S+)/g;
  let m;
  while ((m = re.exec(t)) !== null) {
    if (m[1] === "hz") devInfo.hz = Number(m[2]) || null;
    else if (m[1] === "order") devInfo.order = Number(m[2]) || 0;
    else if (m[1] === "stray") devInfo.stray = Number(m[2]) || 0;
  }
}

function pump(append) {
  // acumula
  let buf = new Uint8Array(rxBuf.length + append.length);
  buf.set(rxBuf, 0);
  buf.set(append, rxBuf.length);
  let i = 0;

  while (i < buf.length) {
    if (buf[i] === 0xAA) {
      if (buf.length - i < 20) break;          // espera frame inteiro
      const f = { type: buf[i + 1], mode: buf[i + 2] };
      const dv = new DataView(buf.buffer, buf.byteOffset + i);
      f.seq = dv.getUint32(4, true);
      f.t0  = dv.getUint32(8, true);
      f.t1  = dv.getUint32(12, true);
      f.lat = dv.getUint32(16, true);
      handleFrame(f);
      i += 20;
    } else {
      let nl = -1;
      for (let j = i; j < buf.length; j++) if (buf[j] === 0x0A) { nl = j; break; }
      if (nl < 0) break;                        // espera '\n'
      const t = decodeText(buf.subarray(i, nl));
      handleText(t);
      i = nl + 1;
    }
  }

  rxBuf = buf.slice(i);                         // resto pendente
  if (rxBuf.length > 128 * 1024) { log.e(I18N.t("log.bufOverflow")); rxBuf = new Uint8Array(0); }
  redraw();
}

/* ============================ serial ============================ */
async function sendLine(cmd) {
  if (!writer) return;
  await writer.write(new TextEncoder().encode(cmd + "\n"));
}

async function connect() {
  try {
    port = await navigator.serial.requestPort();
    await port.open({ baudRate: 115200 });
    writer = port.writable.getWriter();
    await port.setSignals?.({ dataTerminalReady: true });

    setUi(true);
    log.m(I18N.t("log.connected"));

    const loop = async () => {
      reader = port.readable.getReader();
      while (port) {
        let r;
        try { r = await reader.read(); }
        catch (e) { if (port) log.e(I18N.t("log.readFailed") + e); break; }
        if (r.done) break;
        if (r.value && r.value.length) pump(r.value);
      }
      if (port) disconnect();
    };
    loop();
    autoStatTimer = setInterval(() => { if (port) sendLine("STAT"); }, 2000);
    await sendLine("VERSION");
  } catch (e) {
    log.e(I18N.t("log.connectError") + e);
    if (port) { try { await port.close(); } catch {} port = null; }
    setUi(false);
  }
}

async function disconnect() {
  clearInterval(autoStatTimer);
  rejectAllWaiters(I18N.t("log.disconnected"));
  if (reader) { try { await reader.releaseLock(); } catch {} reader = null; }
  if (writer) { try { await writer.releaseLock(); } catch {} writer = null; }
  if (port) { try { await port.close(); } catch {} port = null; }
  stopClock();
  setUi(false);
  log.m(I18N.t("log.disconnected"));
}

/* ============================ UI ============================ */
function setUi(on) {
  $("btn-disconnect").disabled = !on;
  $("btn-apply").disabled = !on;
  $("btn-start").disabled = !on;
  $("btn-stop").disabled = !on;
  $("btn-stat").disabled = !on;
  $("btn-reset").disabled = !on;
  const anyData = DATA.click.length > 0 || DATA.motion.length > 0;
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
/* Espelho do CFG_DEFAULT de firmware-rp2350/main.c: é o que o dispositivo usa
   depois do RESET. tests/app.smoke.mjs confere que os dois não divergem. */
const FW_DEFAULT = cfgOf("f", "r", "c", 200000, 100000, 5000, 5000);

/* mode: null = preserva o eixo atual. holdoff em ms (a UI usa ms, o firmware µs). */
const PRESETS = {
  fita:    { t0pull: "up", edge: "f", mode: "c", holdoff: 200 },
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
  $("cfg-holdoff").value = p.holdoff;
  cfgNote();
}

function matchPreset() {
  const pull = $("cfg-t0pull").value, edge = $("cfg-edge").value, mode = $("cfg-mode").value;
  const ho = holdoffMs();
  for (const [key, p] of Object.entries(PRESETS)) {
    if (p.t0pull === pull && p.edge === edge && p.holdoff === ho && (!p.mode || p.mode === mode)) return key;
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
  $("cfg-timeout").value = FW_DEFAULT.timeout_us;
  $("cfg-rest").value = FW_DEFAULT.rest_ms;
  $("cfg-quiet").value = FW_DEFAULT.quiet_ms;
  deviceCfg = FW_DEFAULT;
  cfgNote();
  log.m(I18N.t("log.resetDone"));
  redraw();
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
  bindPinoutZoom();
  $("btn-connect").onclick = connect;
  $("btn-disconnect").onclick = disconnect;
  $("btn-theme").onclick = () =>
    applyTheme(document.documentElement.dataset.theme === "light" ? "dark" : "light");

  $("btn-apply").onclick = async () => {
    try { await applyConf(); } catch (e) { log.e(e.message); }
  };
  $("btn-start").onclick = startMeasurement;
  $("btn-stop").onclick  = async () => { stopClock(); redraw(); await sendLine("STOP"); };
  $("btn-stat").onclick  = async () => { logNextStat = true; await sendLine("STAT"); };
  $("btn-reset").onclick = resetDevice;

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
  $("btn-clear").onclick = () => {
    clearData();
    if (running) startedAt = Date.now();          /* segue medindo, a partir de zero */
    else { sessionCfg = null; elapsedFinal = 0; startedAt = 0; }
    setUi(Boolean(port)); redraw();
  };

  // redraw em intervalos curtos para acompanhar tráfego alto
  setInterval(redraw, 250);

  // re-traduz conteúdo dinâmico ao trocar o idioma
  window.addEventListener("i18n:change", () => {
    cfgNote();
    setUi(Boolean(port));
    if (!("serial" in navigator)) $("conn-hint").textContent = I18N.t("ws.notAvail");
  });
}

/* ============================ export ============================ */
const EXPORT_KINDS = ["txt", "csv", "md", "json"];

function reportContext() {
  return {
    data: DATA,
    counters: stCounters,
    config: sessionCfg || readConfig(),
    dev: devInfo,
    elapsedMs: elapsedNow()
  };
}

function exportReport(kind) {
  const out = Report.build(reportContext());
  const type = out.mime[kind];
  download(blob(out[kind], type), `${I18N.t("exp.csvName")}_${ts()}.${out.ext[kind]}`, type);
  unsaved = false;
}

function readConfig() {
  return {
    t0pull: $("cfg-t0pull").value, edge: $("cfg-edge").value,
    mode: $("cfg-mode").value, holdoff_ms: holdoffMs(), holdoff_us: holdoffUs(),
    timeout_us: timeoutUs(),
    rest_ms: msFieldUs("cfg-rest") / 1000, rest_us: msFieldUs("cfg-rest"),
    quiet_ms: msFieldUs("cfg-quiet") / 1000, quiet_us: msFieldUs("cfg-quiet")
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
redraw();