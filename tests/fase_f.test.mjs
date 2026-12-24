/* Medidor de Latência — F1: autoteste pelo app (node tests/fase_f.test.mjs). */

import { createApp, checker } from "./lib/app-sandbox.mjs";

const { ok, done } = checker();
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const OK_LINE = "#SELFTEST ok n=500/500 esperado_ns=100000 min_ns=100000 max_ns=100000 fora=0 primeiro_ns=0 timeouts=0 order=0 dropped=0 stray=0";
const T1_LINE = "#SELFTEST falhou motivo=sem_t1 n=0/500 esperado_ns=100000 min_ns=0 max_ns=0 fora=0 primeiro_ns=0 timeouts=500 order=0 dropped=0 stray=0";

/* ---------- caminho feliz ---------- */
{
  const A = createApp();
  const T = A.get("I18N.t");
  A.get("setUi(true)");
  ok("F1 botão habilitado ao conectar", A.cache.get("btn-selftest").disabled === false);
  const q = A.click("btn-selftest");
  await A.tick();
  ok("F1 manda SELFTEST 500 100", A.sent.includes("SELFTEST 500 100"), A.sent);
  A.feed("#ACK SELFTEST 500 100");
  await q;
  ok("F1 botão desabilitado enquanto roda", A.cache.get("btn-selftest").disabled === true);
  A.get("setUi(true)");      /* setUi também é o redesenho (idioma, sessões) */
  ok("F1 redesenho não solta o botão nem o autoteste", A.cache.get("btn-selftest").disabled === true && A.get("selftestTimer") !== null);
  ok("F1 log explica a ligação", A.logs().some((l) => l.text === T("log.selftestRun")), A.logs());
  A.feed(OK_LINE);
  await A.tick();
  const L = A.logs();
  ok("F1 resultado ok no log, sem erro", L.some((l) => l.cls === "m" && l.text.startsWith(T("log.selftestOk"))), L);
  ok("F1 linha crua também vai para o log", L.some((l) => l.text === OK_LINE), L);
  ok("F1 botão volta", A.cache.get("btn-selftest").disabled === false);
  ok("F1 nenhuma amostra", A.get("DATA.click.length + DATA.motion.length") === 0);
  A.dispose();
}

/* ---------- falha: diz o motivo e onde olhar ---------- */
{
  const A = createApp();
  const T = A.get("I18N.t");
  A.get("setUi(true)");
  const q = A.click("btn-selftest");
  await A.tick();
  A.feed("#ACK SELFTEST 500 100");
  await q;
  A.feed(T1_LINE);
  await A.tick();
  const L = A.logs();
  ok("F1 falha como erro, com a dica do motivo",
     L.some((l) => l.cls === "e" && l.text.includes(T("selftest.why.sem_t1"))), L);
  ok("F1 botão volta depois da falha", A.cache.get("btn-selftest").disabled === false);
  A.dispose();
}

/* ---------- com a medição rodando: não manda ---------- */
{
  const A = createApp();
  const T = A.get("I18N.t");
  A.get("setUi(true)");
  await A.startOk("#ACK START 1");
  A.sent.length = 0;
  await A.click("btn-selftest");
  await A.tick();
  ok("F1 medindo: não manda SELFTEST", !A.sent.some((s) => s.startsWith("SELFTEST")), A.sent);
  ok("F1 medindo: avisa", A.logs().some((l) => l.cls === "e" && l.text === T("log.selftestBusy")), A.logs());
  A.dispose();
}

/* ---------- firmware antigo: #ERR comando desconhecido ---------- */
{
  const A = createApp();
  A.get("setUi(true)");
  const q = A.click("btn-selftest");
  await A.tick();
  A.feed("#ERR comando desconhecido");
  await q;
  await A.tick();
  ok("F1 firmware antigo: botão volta", A.cache.get("btn-selftest").disabled === false);
  ok("F1 firmware antigo: erro no log", A.logs().some((l) => l.cls === "e"), A.logs());
  A.dispose();
}

/* ---------- ACK sem resultado: não fica preso ---------- */
{
  const A = createApp();
  const T = A.get("I18N.t");
  A.get("setUi(true); selftestExtraMs = 30;");
  const q = A.click("btn-selftest");
  await A.tick();
  A.feed("#ACK SELFTEST 500 100");
  await q;
  await wait(500 * 5.1 + 80);       /* duração prevista (n x período) + a margem do teste */
  ok("F1 sem resultado: botão volta", A.cache.get("btn-selftest").disabled === false);
  ok("F1 sem resultado: avisa", A.logs().some((l) => l.cls === "e" && l.text === T("log.selftestNoResult")), A.logs());
  /* um resultado atrasado não quebra nada */
  A.feed(OK_LINE);
  await A.tick();
  ok("F1 resultado atrasado ainda vai para o log", A.logs().some((l) => l.text === OK_LINE));
  A.dispose();
}

/* ---------- desconectar no meio ---------- */
{
  const A = createApp();
  A.get("setUi(true)");
  const q = A.click("btn-selftest");
  await A.tick();
  A.feed("#ACK SELFTEST 500 100");
  await q;
  A.get("setUi(false)");
  ok("F1 desconectado: botão desabilitado", A.cache.get("btn-selftest").disabled === true);
  A.get("setUi(true)");
  ok("F1 reconectado: botão livre (o autoteste antigo não segura)", A.cache.get("btn-selftest").disabled === false);
  A.dispose();
}

done();
