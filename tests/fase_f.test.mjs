/* Medidor de Latência — fase F pelo app (node tests/fase_f.test.mjs):
   F1 autoteste, F3 detalhes do report, F4 duração do pressionamento. */

import { createApp, checker, packet, frames } from "./lib/app-sandbox.mjs";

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

/* ======================= F3: detalhes do report ======================= */
/* Pacote kind 4 (16 bytes): [0]=sessão [1]=flags [2]=botões [4..7]=seq
   [8..9]=dx [10..11]=dy [12..15]=instante do CH32. */
const detail = (sess, seq, dx, dy, btn = 0, flags = 2) => {
  const b = new Uint8Array(16), dv = new DataView(b.buffer);
  b[0] = sess; b[1] = flags; b[2] = btn;
  dv.setUint32(4, seq, true); dv.setInt16(8, dx, true); dv.setInt16(10, dy, true); dv.setUint32(12, 123, true);
  return packet(4, [...b]);
};

/* motion: amostras seq 1..6 de 1 ms a 6 ms; detalhes com |d| = 1, 2, ... 6 */
async function motionApp() {
  const A = createApp();
  A.setValue("cfg-mode", "m");
  await A.startOk("#ACK START 3");
  A.pump(frames([1, 2, 3, 4, 5, 6].map((k) => [0, 1, k, k * 1000000, 3])));
  for (const k of [1, 2, 3, 4, 5, 6]) A.pump(detail(3, k, k % 2 ? k : -k, 0, 0));
  return A;
}

{
  const A = await motionApp();
  const m = A.get("DATA.motion");
  ok("F3 detalhe vai para a amostra do seq", m[1].dx === -2 && m[1].dy === 0 && m[1].btn === 0 && m[4].dx === 5, m.slice(0, 2));
  A.pump(detail(9, 6, 77, 77));                     /* outra sessão */
  A.pump(detail(3, 999, 77, 77));                   /* seq que não existe */
  ok("F3 detalhe de outra sessão ou seq desconhecido não muda nada",
     A.get("DATA.motion")[5].dx === -6 && A.get("stCounters.detail") === 6, A.get("stCounters.detail"));
  ok("F3 pacote kind 4 não conta como corrompido", A.get("stCounters.corrupt") === 0);
  const before = A.logs().length;
  A.feed("#DET on=1 ok=6 lost=2 bad=1 gap=3 sess=3");
  ok("F3 #DET lido e fora do log", A.get("devInfo.det_on") === 1 && A.get("devInfo.det_ok") === 6 &&
     A.get("devInfo.det_lost") === 2 && A.get("devInfo.det_bad") === 1 && A.get("devInfo.det_gap") === 3 &&
     A.logs().length === before);
  A.feed("#DET on=1 ok=50 lost=50 bad=0 gap=0 sess=2");
  ok("F3 #DET de outra sessão não muda os contadores", A.get("devInfo.det_ok") === 6);

  /* relatório: colunas e leituras com detalhe, report@3 */
  let r = A.report();
  ok("F3 JSON report@3", r.j.schema === "gamer-latency-meter/report@3", r.j.schema);
  ok("F3 JSON leituras com dx/dy/botões", r.j.axes.motion.readings[1].dx === -2 && r.j.axes.motion.readings[1].buttons === 0, r.j.axes.motion.readings[1]);
  ok("F3 JSON contadores do detalhe", r.j.counters.detail_ok === 6 && r.j.counters.detail_lost === 2 && r.j.counters.detail_gap === 3, r.j.counters);
  ok("F3 CSV com colunas dx/dy/buttons no bloco que tem detalhe", r.csv.includes('"sample","seq","latency_ms","dx","dy","buttons"') &&
     r.csv.includes("\n2,2,2.00,-2,0,0\n"), r.csv.split("\n").filter((l) => /sample|^2,/.test(l)));

  /* filtro: só |d| >= 4 entra na estatística do movimento, na tela e no relatório */
  A.get("setMotionFilter(4, null)");
  const st = A.get("statsCached(viewSamples(DATA, 'motion'))");
  ok("F3 filtro na estatística da tela", st.n === 3 && st.min === 4000000, st);
  r = A.report();
  ok("F3 filtro no JSON", r.j.filter && r.j.filter.motion_min === 4 && r.j.filter.motion_max === null &&
     r.j.axes.motion.samples === 3 && r.j.axes.motion.samples_all === 6, [r.j.filter, r.j.axes.motion.samples]);
  const T = A.get("I18N.t");
  const warn = T("rep.filterOn", { n: 3, all: 6, min: 4, max: "\u221e" });
  ok("F3 filtro avisado em todos os formatos", [r.txt, r.md, r.csv].every((x) => x.includes(warn)) && r.j.warnings.includes(warn), warn);
  A.get("setMotionFilter(null, 2)");
  ok("F3 filtro com máximo", A.get("statsCached(viewSamples(DATA, 'motion')).n") === 2);
  A.get("setMotionFilter(null, null)");
  ok("F3 sem filtro: todas", A.get("viewSamples(DATA, 'motion')") === A.get("DATA.motion"));
  A.dispose();
}

/* exportar e importar mantém os detalhes */
{
  const A = await motionApp();
  const C = createApp();
  const json = A.get("sessionJson")(A.get("currentSession.id"));
  ok("F3 importa report@3", C.get("importSessionsText")(json).ok === 1);
  const s = C.get("sessions[0]");
  ok("F3 importado mantém dx/dy", s.data.motion[1].dx === -2 && s.data.motion[0].dx === 1, s.data.motion[1]);
  const evil = JSON.parse(json);
  evil.axes.motion.readings[0].dx = "1<script>";
  ok("F3 importa recusa dx inválido", C.get("importSessionsText")(JSON.stringify(evil)).ok === 0);
  A.dispose(); C.dispose();
}

/* ======================= F4: duração do pressionamento ======================= */
/* Pacote kind 3 (40 bytes): [0]=tipo [1]=2 [2]=flags [3]=sessão [4..7]=seq
   [8..23]=t0p,t0r,t1r,t1f [24]=hold_t1_ns [28]=hold_t0_ns [32]=press_ns [36]=release_ns (i32) */
const holdPkt = (type, seq, ht1, ht0, press, rel, sess = 5) => {
  const b = new Uint8Array(40), dv = new DataView(b.buffer);
  b[0] = type; b[1] = 2; b[2] = rel < 0 ? 1 : 0; b[3] = sess;
  dv.setUint32(4, seq, true);
  dv.setUint32(8, 1000, true); dv.setUint32(12, 2000, true); dv.setUint32(16, 3000, true); dv.setUint32(20, 4000, true);
  dv.setUint32(24, ht1, true); dv.setUint32(28, ht0, true); dv.setUint32(32, press, true); dv.setInt32(36, rel, true);
  return packet(3, [...b]);
};

async function holdApp(n = 3) {
  const A = createApp();
  A.setValue("cfg-mode", "h");
  A.setValue("cfg-holdmax", "1500");
  A.setValue("cfg-metric", "hold_t1");
  await A.startOk("#ACK START 5");
  for (let k = 1; k <= n; k++) A.pump(holdPkt(0, k, k * 80e6, k * 80e6 + 1e6, 500e3, k === 2 ? -300e3 : 400e3));
  return A;
}

{
  const A = await holdApp();
  ok("F4 CONF no modo h com o 8º campo", A.sent.some((x) => /^CONF \S+ [rf] h \d+ \d+ \d+ \d+ 1500000$/.test(x)), A.sent);
  const h = A.get("DATA.hold");
  ok("F4 frames de duração guardados", h.length === 3 && h[0].holdT1 === 80e6 && h[1].release === -300e3 &&
     h[1].flags === 1 && h[2].press === 500e3 && h[0].holdT0 === 81e6, h[1]);
  ok("F4 nada vai para clique/movimento", A.get("DATA.click.length + DATA.motion.length") === 0);
  ok("F4 kind 3 não é corrompido", A.get("stCounters.corrupt") === 0);
  const rel = A.get("viewSamples(DATA, 'release')");
  ok("F4 métrica release (com negativo)", rel.length === 3 && rel[1].lat === -300e3, rel.map((r) => r.lat));
  ok("F4 tela mostra a métrica escolhida", A.get("currentMode()") === "hold_t1" &&
     A.get("statsCached(viewSamples(DATA, currentMode())).p50") === 160e6);
  A.pump(holdPkt(1, 4, 0, 0, 0, 0));
  A.pump(holdPkt(0, 7, 1e6, 1e6, 1e5, 1e5));
  ok("F4 timeout e buraco no seq contados", A.get("stCounters.timeouts") === 1 && A.get("stCounters.lost") === 2,
     [A.get("stCounters.timeouts"), A.get("stCounters.lost")]);
  A.pump(holdPkt(0, 8, 1e6, 1e6, 1e5, 1e5, 4));
  ok("F4 frame de outra sessão descartado", A.get("DATA.hold.length") === 4);

  const r = A.report();
  const T = A.get("I18N.t");
  ok("F4 relatório com título próprio", r.txt.includes(T("rep.titleHold")) && r.md.includes(T("rep.titleHold")), r.txt.slice(0, 200));
  ok("F4 CSV: um bloco por métrica", (r.csv.match(/"sample","seq"/g) || []).length === 4, (r.csv.match(/"sample","seq".*/g) || []));
  ok("F4 latência negativa legível", r.txt.includes("-300,0 \u00b5s"), r.txt.split("\n").filter((l) => l.includes("-300")));
  ok("F4 JSON axes.hold com as 4 métricas", r.j.axes.hold && ["hold_t1", "hold_t0", "press", "release"].every((k) => r.j.axes.hold.metrics[k]) &&
     r.j.axes.hold.metrics.release.stats.min === -300e3 && !r.j.axes.click, Object.keys(r.j.axes));
  ok("F4 JSON leituras com tudo", r.j.axes.hold.readings.length === 4 && r.j.axes.hold.readings[1].release_ns === -300e3 &&
     r.j.axes.hold.readings[1].hold_t1_ns === 160e6 && r.j.axes.hold.readings[1].flags === 1, r.j.axes.hold.readings[1]);
  ok("F4 JSON config com modo h e hold_timeout", r.j.config.mode === "h" && r.j.config.hold_timeout_us === 1500000, r.j.config);

  /* exportar e importar */
  const C = createApp();
  const json = A.get("sessionJson")(A.get("currentSession.id"));
  ok("F4 importa sessão de duração", C.get("importSessionsText")(json).ok === 1);
  const s = C.get("sessions[0]");
  ok("F4 importada com as leituras e a config", s.data.hold.length === 4 && s.data.hold[1].release === -300e3 &&
     s.cfg.mode === "h" && s.cfg.hold_timeout_us === 1500000, [s.data.hold.length, s.cfg]);
  const evil = JSON.parse(json);
  evil.axes.hold.readings[0].release_ns = "x";
  ok("F4 importa recusa leitura inválida", C.get("importSessionsText")(JSON.stringify(evil)).ok === 0);
  A.dispose(); C.dispose();
}

/* parar sozinho conta os pressionamentos */
{
  const A = createApp();
  A.setValue("cfg-mode", "h");
  A.setValue("cfg-target", "2");
  await A.startOk("#ACK START 1");
  A.pump(holdPkt(0, 1, 1e6, 1e6, 1e5, 1e5, 1));
  A.pump(holdPkt(0, 2, 1e6, 1e6, 1e5, 1e5, 1));
  await A.tick();
  ok("F4 parar após N pressionamentos", A.sent.includes("STOP"), A.sent);
  A.dispose();
}

/* ACK do CONF com 8 campos e modo h */
{
  const A = createApp();
  const c = A.get("parseAckConf")("#ACK CONF up f h 10000 100000 5000 5000 2500000");
  ok("F4 eco de 8 campos", c && c.mode === "h" && c.hold_timeout_us === 2500000 && c.rest_us === 5000, c);
  const old = A.get("parseAckConf")("#ACK CONF up f c 200000 100000 5000 5000");
  ok("F4 eco antigo de 7 campos ainda lido", old && old.hold_timeout_us === null, old);
  A.dispose();
}

done();
