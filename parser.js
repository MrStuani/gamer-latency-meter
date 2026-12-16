/* Medidor de Latência — parser do stream do dispositivo: frames binários e
   linhas de texto "#". Script clássico (sem módulos ES). */

"use strict";

let rxBuf = new Uint8Array(0);
let logNextStat = false;   // o próximo #STAT responde ao botão STAT e vai para o log

/* ============================ parser do stream ============================ */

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
