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

    reader = port.readable.getReader();
    readLoop();
    autoStatTimer = setInterval(autoStat, 2000);
    await sendLine("VERSION");
  } catch (e) {
    log.e(I18N.t("log.connectError") + e);
    if (port) { try { await port.close(); } catch {} port = null; }
    setUi(false);
  }
}

/* Lê até a porta fechar. Se o reader não é mais este (disconnect já soltou
   tudo), sai quieto: o erro do cancel não é falha de leitura. */
async function readLoop() {
  const rd = reader;
  const mine = () => port && reader === rd;
  while (mine()) {
    let r;
    try { r = await rd.read(); }
    catch (e) { if (mine()) log.e(I18N.t("log.readFailed") + e); break; }
    if (r.done) break;
    if (r.value && r.value.length) pump(r.value);
  }
  if (mine()) disconnect();
}

/* STAT a cada 2 s. Com o cabo solto a escrita falha; quem avisa é o laço de
   leitura, que termina e desconecta. */
function autoStat() {
  if (!port || !writer) return Promise.resolve();
  return sendLine("STAT").catch(() => {});
}

/* Solta tudo uma vez só, mesmo chamado pelo botão e pelo fim do laço ao mesmo
   tempo. port/reader/writer vão a null antes de qualquer await: o laço de
   leitura vê isso e não registra erro falso nem chama disconnect de novo. O
   cancel() termina o read() pendente; sem ele releaseLock() falha. */
let disconnecting = null;
function disconnect() {
  if (disconnecting) return disconnecting;
  const p = port, rd = reader, wr = writer;
  port = null; reader = null; writer = null;
  clearInterval(autoStatTimer);
  rejectAllWaiters(I18N.t("log.disconnected"));
  disconnecting = (async () => {
    if (rd) { try { await rd.cancel(); } catch {} try { rd.releaseLock(); } catch {} }
    if (wr) { try { wr.releaseLock(); } catch {} }
    if (p) { try { await p.close(); } catch {} }
    stopClock();
    setUi(false);
    if (p || rd || wr) log.m(I18N.t("log.disconnected"));
  })().finally(() => { disconnecting = null; });
  return disconnecting;
}
