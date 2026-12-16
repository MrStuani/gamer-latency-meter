/* Medidor de Latência — WebSerial: porta, conexão e comandos com resposta
   (#ACK/#ERR). Script clássico (sem módulos ES). */

"use strict";

let port = null;
let reader = null;
let writer = null;
let autoStatTimer = null;
let replyTimeoutMs = 1500; // espera por #ACK/#ERR de um comando
const waiters = [];        // comandos aguardando resposta, em ordem de envio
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
    resetParser();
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
