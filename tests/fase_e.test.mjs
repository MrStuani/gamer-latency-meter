/* Medidor de Latência — fase E da revisão: robustez (node tests/fase_e.test.mjs). */

import { createApp, checker } from "./lib/app-sandbox.mjs";

const { ok, done } = checker();
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/* Rejeições que ninguém tratou, vindas do app (vm) ou do teste. */
const unhandled = [];
process.on("unhandledRejection", (e) => unhandled.push(String(e && e.message || e)));
/* Um onclick async que rejeita, no navegador, é rejeição solta: conta igual. */
const press = (A, id) => Promise.resolve(A.click(id)).catch((e) => unhandled.push("onclick: " + (e && e.message || e)));

/* ---------- E2: cabo solto — escrever falha ---------- */
{
  const A = createApp();
  await A.startOk("#ACK START 1");
  A.get("writer = { write: async () => { throw new Error('NetworkError: cabo solto'); } }");
  unhandled.length = 0;
  await press(A, "btn-stop");
  await wait(20);
  ok("E2 STOP com o cabo solto: sem rejeição solta", unhandled.length === 0, unhandled);
  ok("E2 STOP com o cabo solto: medição parada", A.get("running") === false);
  await press(A, "btn-stat");
  await wait(20);
  ok("E2 botão STAT com o cabo solto: sem rejeição solta", unhandled.length === 0, unhandled);
  /* o STAT automático (setInterval do connect) */
  await A.get("autoStat()");
  await wait(20);
  ok("E2 STAT automático com o cabo solto: sem rejeição solta", unhandled.length === 0, unhandled);
  A.dispose();
}

/* ---------- E2: desconectar com uma leitura pendente ---------- */
{
  const A = createApp();
  A.get(`
    __calls = [];
    port = { close: async () => __calls.push("close") };
    writer = { write: async () => {}, releaseLock: () => __calls.push("w.release") };
    /* read() só termina quando alguém cancela, como no navegador */
    let __done;
    reader = {
      read: () => new Promise((res, rej) => { __done = rej; }),
      cancel: async () => { __calls.push("cancel"); __done(new Error("AbortError: cancelado")); },
      releaseLock: () => { __calls.push("r.release"); if (!__calls.includes("cancel")) throw new TypeError("read pendente"); }
    };
  `);
  /* o laço de leitura do connect(), sobre o reader falso */
  A.get("readLoop()");
  await wait(5);
  const before = A.logs().length;
  await A.get("disconnect()");
  await wait(20);
  const calls = A.get("__calls");
  ok("E2 cancel antes de soltar a trava", calls.indexOf("cancel") >= 0 && calls.indexOf("cancel") < calls.indexOf("r.release"), calls);
  ok("E2 porta fechada", calls.includes("close") && A.get("port") === null && A.get("reader") === null);
  const after = A.logs().slice(0, A.logs().length - before);
  ok("E2 sem erro falso de leitura", !after.some((l) => l.text.startsWith(A.get("I18N.t")("log.readFailed"))), after);
  ok("E2 'desconectado' uma vez só",
     after.filter((l) => l.text === A.get("I18N.t")("log.disconnected")).length === 1, after);
  /* disconnect() duas vezes seguidas (botão + fim do laço) não quebra */
  unhandled.length = 0;
  await Promise.all([A.get("disconnect()"), A.get("disconnect()")]);
  await wait(10);
  ok("E2 disconnect repetido não quebra", unhandled.length === 0, unhandled);
  A.dispose();
}

done();
