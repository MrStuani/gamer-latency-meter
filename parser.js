/* Medidor de Latência — parser do stream do dispositivo (protocolo v2,
   firmware-rp2350/proto.h). Script clássico (sem módulos ES).

   Cada mensagem chega como COBS(ver | kind | len | payload | crc16) 0x00:
   kind 1 = frame de medição (20 bytes), kind 2 = linha de texto "#...",
   kind 3 = frame de duração do pressionamento (40 bytes, modo h, F4),
   kind 4 = detalhes do report de uma amostra (16 bytes, F3).
   Um byte perdido invalida só o pacote em que caiu; o próximo 0x00 realinha. */

"use strict";

const PROTO_VERSION = 2, KIND_FRAME = 1, KIND_TEXT = 2, KIND_HOLD = 3, KIND_DETAIL = 4;
const FRAME_LEN = 20, HOLD_LEN = 40, DETAIL_LEN = 16;
const RX_MAX = 128 * 1024;  // sem 0x00 por tanto tempo: não é o protocolo v2

let rxBuf = new Uint8Array(0);
let logNextStat = false;   // o próximo #STAT responde ao botão STAT e vai para o log
let oldFwWarned = false;   // o aviso de firmware antigo sai uma vez por conexão

/* ============================ parser do stream ============================ */

/* Nova conexão: descarta restos da anterior. */
function resetParser() {
  rxBuf = new Uint8Array(0);
  oldFwWarned = false;
  rxOpen = true; rxSess = null; rxAwaitStart = false;
  if (statMode === "live" && hasData(DATA)) statMode = "sameSess";
}

/* Frame de outra sessão (ainda no anel do Pico) ou fora da medição: não é
   amostra nem perda desta sessão. */
const frameWanted = (f) => rxOpen && (rxSess === null || f.sess === rxSess);

function handleFrame(f) {
  if (!frameWanted(f)) return;
  const mode = f.mode === 1 ? "motion" : "click";
  const seq  = f.seq;
  /* Cada seq do firmware gera exatamente um frame: um buraco é frame perdido. */
  if (lastSeq !== null && seq > lastSeq + 1) stCounters.lost += seq - lastSeq - 1;
  lastSeq = seq;
  switch (f.type) {
    case 0: {
      /* Cheio: a amostra não entra, mas é contada e aparece como corte. */
      if (DATA[mode].length < MAX_SAMPLES) DATA[mode].push({ seq, t0: f.t0, t1: f.t1, lat: f.lat });
      else stCounters["cut_" + mode]++;
      stCounters.total++;   /* nunca muda running: só START/STOP decidem a medição */
      if (runTarget && mode === targetAxis() && DATA[mode].length >= runTarget) targetReached();
      break;
    }
    case 1: stCounters.timeouts++; log.t(I18N.t("log.timeout", { seq, us: timeoutUs() })); break;
    case 2: log.e(I18N.t("log.order", { seq: seq })); break;
    case 3: stCounters.drops++;  log.t(I18N.t("log.dropped", { seq })); break;
  }
}

/* F4: um pressionamento (modo h). Mesmo seq, sessão e tipos do frame de 20. */
function handleHold(f) {
  if (!frameWanted(f)) return;
  if (lastSeq !== null && f.seq > lastSeq + 1) stCounters.lost += f.seq - lastSeq - 1;
  lastSeq = f.seq;
  switch (f.type) {
    case 0:
      if (DATA.hold.length < MAX_SAMPLES) DATA.hold.push(f.row);
      else stCounters.cut_hold++;
      stCounters.total++;
      if (runTarget && targetAxis() === "hold" && DATA.hold.length >= runTarget) targetReached();
      break;
    case 1: stCounters.timeouts++; log.t(I18N.t("log.holdTimeout", { seq: f.seq })); break;
    case 2: log.e(I18N.t("log.order", { seq: f.seq })); break;
    case 3: stCounters.drops++; log.t(I18N.t("log.dropped", { seq: f.seq })); break;
  }
}

/* F3: dx, dy e botões do report que gerou a borda T1 de uma amostra. Chega
   logo depois do frame dela: procura do fim para o começo, num trecho curto. */
const DETAIL_SEARCH = 512;
const DETAIL_F_GUESSED = 4;   // o CH32 não entendeu o descritor do mouse: dx/dy adivinhados
function handleDetail(d) {
  /* O detalhe vem depois da amostra: o da última chega com a entrada já fechada
     (parar após N). Basta ser da sessão; a procura pelo seq faz o resto. */
  if (rxAwaitStart || (rxSess === null ? !rxOpen : d.sess !== rxSess)) return;
  for (const axis of ["motion", "click"]) {
    const arr = DATA[axis];
    for (let i = arr.length - 1; i >= 0 && i >= arr.length - DETAIL_SEARCH; i--) {
      if (arr[i].seq !== d.seq) continue;
      if (arr[i].dx === undefined) stCounters.detail++;
      arr[i].dx = d.dx; arr[i].dy = d.dy; arr[i].btn = d.btn;
      if ((d.flags & DETAIL_F_GUESSED) && !arr[i].guess) { arr[i].guess = 1; stCounters.guessed++; }
      detailVersion++;
      return;
    }
  }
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
  if (t.startsWith("#DET ")) { parseDet(t); return; }
  if (t.startsWith("#SELFTEST")) {
    log.m(t);
    selftestResult(t);
    return;
  }
  if (t.startsWith("#VER")) {
    devInfo.ver = t.replace(/^#VER\s*/i, "").trim() || null;
    log.m(t);
    return;
  }
  (t.startsWith("#ERR") ? log.e : log.m)(t);
  rxOnReply(t);
  settleReply(t);
}

const STAT_COUNTERS = ["order", "stray", "bounce", ...LOSS_KEYS];

function parseStat(t) {
  const re = /(\w+)=(\S+)/g;
  let m;
  /* sess (v2.1.0): os contadores são da sessão que o core 1 já zerou. Um STAT de
     outra sessão (antes de o START rodar no core 1) só atualiza o hz. */
  const s = /\bsess=(\d+)/.exec(t);
  const mine = statAccepted(s ? Number(s[1]) : null);
  while ((m = re.exec(t)) !== null) {
    if (m[1] === "hz") devInfo.hz = Number(m[2]) || null;
    else if (STAT_COUNTERS.includes(m[1]) && mine) setDevCounter(m[1], Number(m[2]) || 0);
  }
  /* Borda perdida no medidor: avisa uma vez por aumento, não a cada STAT. */
  const loss = devLoss(devInfo);
  if (loss > lossLogged) {
    lossLogged = loss;
    log.e(I18N.t("rep.lossAlert") + " (" + LOSS_KEYS.map((k) => k + "=" + devInfo[k]).join(" ") + ")");
  }
}

/* "#DET on=1 ok=.. lost=.. bad=.. gap=.. sess=n": mesma regra de sessão do STAT. */
function parseDet(t) {
  const kv = {};
  for (const m of t.matchAll(/(\w+)=(\d+)/g)) kv[m[1]] = Number(m[2]);
  if (!statAccepted(kv.sess === undefined ? null : kv.sess)) return;
  devInfo.det_on = kv.on ? 1 : 0;
  for (const k of DET_KEYS) setDevCounter("det_" + k, kv[k] || 0);
}

/* CRC16-CCITT-FALSE (poly 0x1021, init 0xFFFF), o mesmo de proto.c. */
function crc16(b, n) {
  let c = 0xffff;
  for (let i = 0; i < n; i++) {
    c ^= b[i] << 8;
    for (let k = 0; k < 8; k++) c = c & 0x8000 ? ((c << 1) ^ 0x1021) & 0xffff : (c << 1) & 0xffff;
  }
  return c;
}

/* COBS -> bytes, ou null se a entrada for inválida. */
function cobsDecode(src) {
  const out = [];
  let i = 0;
  while (i < src.length) {
    const code = src[i++];
    if (code === 0) return null;
    for (let j = 1; j < code; j++) {
      if (i >= src.length) return null;
      out.push(src[i++]);
    }
    if (code !== 0xff && i < src.length) out.push(0);
  }
  return Uint8Array.from(out);
}

/* Um pacote sem o 0x00 final. Inválido (tamanho, versão ou CRC): conta e descarta. */
function handlePacket(enc) {
  const p = cobsDecode(enc);
  const len = p && p.length >= 6 ? p[2] | (p[3] << 8) : -1;
  if (!p || p[0] !== PROTO_VERSION || p.length !== len + 6 ||
      crc16(p, len + 4) !== (p[len + 4] | (p[len + 5] << 8))) {
    stCounters.corrupt++;
    return;
  }
  const body = p.subarray(4, 4 + len);
  if (p[1] === KIND_TEXT) { handleText(decodeText(body)); return; }
  if (p[1] === KIND_HOLD && len === HOLD_LEN) {
    const dv = new DataView(body.buffer, body.byteOffset, HOLD_LEN);
    const u = (o) => dv.getUint32(o, true);
    handleHold({ type: body[0], sess: body[3], seq: u(4),
                 row: { seq: u(4), t0p: u(8), t0r: u(12), t1r: u(16), t1f: u(20), holdT1: u(24), holdT0: u(28),
                        press: u(32), release: dv.getInt32(36, true), flags: body[2] } });
    return;
  }
  if (p[1] === KIND_DETAIL && len === DETAIL_LEN) {
    const dv = new DataView(body.buffer, body.byteOffset, DETAIL_LEN);
    handleDetail({ sess: body[0], flags: body[1], btn: body[2], seq: dv.getUint32(4, true),
                   dx: dv.getInt16(8, true), dy: dv.getInt16(10, true) });
    return;
  }
  if (p[1] !== KIND_FRAME || len !== FRAME_LEN) { stCounters.corrupt++; return; }
  const dv = new DataView(body.buffer, body.byteOffset, FRAME_LEN);
  handleFrame({ type: body[0], mode: body[1], sess: body[3], seq: dv.getUint32(4, true), t0: dv.getUint32(8, true),
                t1: dv.getUint32(12, true), lat: dv.getUint32(16, true) });
}

/* Firmware até a v1.1.0 manda frames 0xAA e linhas com '\n', sem pacotes:
   o "#VER ... v1.x" chega como texto puro. Avisa uma vez para regravar o Pico. */
function warnOldFirmware(chunk) {
  if (oldFwWarned) return;
  const m = /#VER (\S+ v1\.\d+\.\d+)/.exec(String.fromCharCode(...chunk.subarray(0, 512)));
  if (!m) return;
  oldFwWarned = true;
  log.e(I18N.t("log.oldFirmware", { ver: m[1] }));
}

function pump(append) {
  warnOldFirmware(append);
  const buf = new Uint8Array(rxBuf.length + append.length);
  buf.set(rxBuf, 0);
  buf.set(append, rxBuf.length);

  let start = 0;
  for (let i = 0; i < buf.length; i++) {
    if (buf[i] !== 0) continue;
    if (i > start) handlePacket(buf.subarray(start, i));
    start = i + 1;
  }

  rxBuf = buf.slice(start);                     // pacote ainda sem o 0x00
  if (rxBuf.length > RX_MAX) { log.e(I18N.t("log.bufOverflow")); rxBuf = new Uint8Array(0); }
  redraw();
}
