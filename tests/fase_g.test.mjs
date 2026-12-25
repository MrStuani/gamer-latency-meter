/* Medidor de Latência — achados da revisão final antes da v2.4.0
   (node tests/fase_g.test.mjs). Cada bloco reproduz um defeito corrigido. */

import { createApp, checker, packet, textPkt, frame, fakeIndexedDB, src } from "./lib/app-sandbox.mjs";

const { ok, done } = checker();
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const stat = (sess, o = {}) => `#STAT run=1 mode=c ok=0 timeouts=0 drops=0 order=0 stray=0 bounce=${o.bounce || 0} ` +
  `fifo_full=0 ring_ovf=0 stall_t0=${o.stall || 0} stall_t1=0 sess=${sess} hz=150000000`;
const detail = (sess, seq, dx, dy, flags = 2, btn = 0) => {
  const b = new Uint8Array(16), dv = new DataView(b.buffer);
  b[0] = sess; b[1] = flags; b[2] = btn;
  dv.setUint32(4, seq, true); dv.setInt16(8, dx, true); dv.setInt16(10, dy, true);
  return packet(4, [...b]);
};

/* 1: contadores de uma medição pronta não somem com RESET nem reconexão */
{
  const A = createApp();
  await A.startOk("#ACK START 5");
  A.pump(frame(0, 0, 1, 1e6, 5));
  A.feed(stat(5, { stall: 5, bounce: 2 }));
  const q = A.click("btn-reset"); await A.tick(); A.feed("#ACK RESET"); await q;
  A.feed(stat(5));
  ok("G1 RESET: a perda da medição continua", A.get("devInfo.stall_t0") === 5 && A.get("devInfo.bounce") === 2, A.get("devInfo"));
  ok("G1 aviso continua na tela", A.get("dataWarnings()").length === 1);
  await A.startOk("#ACK START 6");
  A.feed(stat(6, { stall: 1 }));
  ok("G1 medição nova conta de novo", A.get("devInfo.stall_t0") === 1);
  A.pump(frame(0, 0, 1, 1e6, 6));
  A.get("resetParser()");
  A.feed(stat(0));
  A.feed("#DET on=1 ok=9 lost=9 bad=0 gap=0 sess=0");
  ok("G1 reconexão com o Pico reiniciado não zera", A.get("devInfo.stall_t0") === 1 && A.get("devInfo.det_lost") === 0);
  A.feed(stat(6, { stall: 3 }));
  ok("G1 reconexão com a mesma sessão atualiza", A.get("devInfo.stall_t0") === 3);
  A.dispose();
}

/* 2: depois do START o formulário edita a sessão nova */
{
  const A = createApp();
  A.get("renderSessions()");
  const first = A.get("currentSession.id");
  A.get("document.getElementById('meta-sess')").value = String(first);
  await A.startOk("#ACK START 1");
  A.pump(frame(0, 0, 1, 1e6, 1));
  await A.startOk("#ACK START 2");
  ok("G2 formulário na sessão nova", Number(A.cache.get("meta-sess").value) === A.get("currentSession.id") &&
     A.get("currentSession.id") !== first, A.cache.get("meta-sess").value);
  A.get("document.getElementById('meta-sess')").value = String(first);
  A.pump(frame(0, 0, 1, 1e6, 2));
  await A.startOk("#ACK START 3");
  ok("G2 sessão antiga escolhida de propósito fica", Number(A.cache.get("meta-sess").value) === first);
  A.dispose();
}

/* 3: duas abas não apagam as sessões uma da outra */
{
  const disk = new Map();
  const A = createApp({ indexedDB: fakeIndexedDB(disk) });
  await wait(20);
  const measure = async (X, n, lat) => { await X.startOk("#ACK START " + n); X.pump(frame(0, 0, 1, lat, n)); };
  await measure(A, 1, 1e6); await measure(A, 2, 2e6); await A.startOk("#ACK START 3");
  await A.get("storeFlush()");
  const B = createApp({ indexedDB: fakeIndexedDB(disk) });
  await wait(20);
  A.pump(frame(0, 0, 1, 3e6, 3)); await A.startOk("#ACK START 4"); await A.get("storeFlush()");
  B.get("renameSession")(B.get("sessions[0].id"), "renomeada");
  await B.get("storeFlush()");
  const C = createApp({ indexedDB: fakeIndexedDB(disk) });
  await wait(20);
  ok("G3 as três sessões continuam, em ordem, com o nome novo", C.get("sessions.length") === 3 &&
     C.get("sessions[0].name") === "renomeada" && C.get("sessions[2].data.click[0].lat") === 3e6,
     C.get("sessions.map((s) => [s.name, s.data.click[0].lat])"));
  C.get("deleteSession")(C.get("sessions[1].id")); await C.get("storeFlush()");
  ok("G3 apagar tira só aquela", disk.get("sessions").size === 2);
  C.get("forgetSessions()"); await C.get("storeFlush()");
  ok("G3 apagar todas", disk.get("sessions").size === 0);
  [A, B, C].forEach((x) => x.dispose());
}
/* registros gravados pela versão anterior (chaves 0, 1, ...) continuam valendo */
{
  const rec = (lat) => ({ v: 1, name: "", meta: {}, cfg: null, startedAt: 0, elapsedMs: 0,
                          data: { click: [{ seq: 1, lat }], motion: [] }, counters: {}, dev: {} });
  const disk = new Map([["sessions", new Map([[0, rec(1)], [1, rec(2)]])]]);
  const A = createApp({ indexedDB: fakeIndexedDB(disk) });
  await wait(20);
  A.get("deleteSession")(A.get("sessions[0].id")); await A.get("storeFlush()");
  ok("G3 chaves antigas", A.get("sessions.length") === 1 && [...disk.get("sessions").keys()].join() === "1");
  A.dispose();
}

/* 4: escolher o modo h na lista baixa o holdoff de clique */
{
  const A = createApp();
  const f = (id) => A.get(`document.getElementById('${id}')`);
  A.setValue("cfg-mode", "h"); A.setValue("cfg-holdoff", undefined);
  f("cfg-holdoff").value = "200";
  A.get("onModeChange()");
  ok("G4 modo h: holdoff de tecla", Number(f("cfg-holdoff").value) === 10, f("cfg-holdoff").value);
  A.setValue("cfg-mode", "c");
  A.get("onModeChange()");
  ok("G4 volta ao clique: holdoff de antes", Number(f("cfg-holdoff").value) === 200, f("cfg-holdoff").value);
  A.dispose();
}

/* 7 e 11: detalhe da última amostra; layout adivinhado */
{
  const A = createApp();
  A.setValue("cfg-mode", "m"); A.setValue("cfg-target", "2");
  await A.startOk("#ACK START 3");
  A.pump(frame(0, 1, 1, 1e6, 3)); A.pump(detail(3, 1, 5, 0));
  A.pump(frame(0, 1, 2, 2e6, 3)); A.pump(detail(3, 2, 50, 0, 2 | 4));
  ok("G7 a última amostra recebe o detalhe", A.get("DATA.motion[1].dx") === 50 && A.get("stCounters.detail") === 2);
  A.pump(detail(2, 2, 99, 0));
  ok("G7 detalhe de outra sessão não entra", A.get("DATA.motion[1].dx") === 50);
  const T = A.get("I18N.t"), msg = T("rep.guessed", { n: 1 });
  ok("G11 aviso na tela e em todos os relatórios", A.get("dataWarnings()").includes(msg) &&
     ["txt", "md", "csv", "json"].every((k) => A.report()[k].includes(msg)), A.get("dataWarnings()"));
  A.get("setMotionFilter")(1, 100);
  ok("G11 fora do filtro", A.get("viewSamples(DATA, 'motion')").length === 1);
  const C = createApp();
  C.get("importSessionsText")(A.get("sessionJson")(A.get("currentSession.id")));
  C.get("setMotionFilter")(1, 100);
  ok("G11 a marca sobrevive a exportar e importar", C.get("viewSamples(sessions[0].data, 'motion')").length === 1);
  A.dispose(); C.dispose();
}

/* 8: corte do modo h na tela */
{
  const A = createApp();
  A.get("stCounters.cut_hold = 7");
  ok("G8 corte do modo h", A.get("dataWarnings()").some((w) => w.includes(A.get("I18N.t")("rep.cut", { n: 7 }))));
  A.dispose();
}

/* 9: o maior "exportar todas" cabe no limite da importação */
{
  const A = createApp();
  A.get(`(() => { const row = { seq: 100000, holdT1: 4294967295, holdT0: 4294967295, press: 4294967295, release: -2147483648, flags: 1 };
    DATA.hold = Array.from({ length: 1000 }, () => row); })()`);
  const len = A.get("allSessionsJson()").length;
  ok("G9 21 sessões de 100 mil cabem", (len / 1000) * 100000 * 21 < A.get("IMPORT_MAX_BYTES") * 1.05 && len < 200000, len);
  A.dispose();
}

/* 12 e 13: comparação */
{
  const A = createApp();
  A.get(`(() => {
    const cfg = (h) => cfgOf("up", "f", "c", 200000, 100000, 5000, 5000, h);
    const mk = (id, mouse, polling, c, base) => ({ id, name: "", meta: { ...emptyMeta(), mouse, polling }, cfg: c, startedAt: 0, elapsedMs: 0,
      data: { click: Array.from({ length: 50 }, (_, i) => ({ seq: i + 1, lat: base + i * 1000 })), motion: [],
              hold: Array.from({ length: 50 }, (_, i) => ({ seq: i + 1, holdT1: base + i * 1000, holdT0: base, press: base, release: 0 })) }, counters: {}, dev: {} });
    sessions.push(mk(101, "X", "1000", cfg(2000000), 9e6), mk(102, "X", "8000", cfg(2000000), 1e6), mk(103, "X", "8000", cfg(null), 1e6),
                  mk(104, "Y", "8000", cfg(2000000), 3e6), mk(105, "X", "8000", cfgOf("f", "r", "c", 200000, 100000, 5000, 5000), 1e6));
  })()`);
  const ids = (a) => Array.from(a).join();
  ok("G13 só junta sessões da mesma montagem", ids(A.get("sessionGroup")(102, 104, "click")) === "102,103", ids(A.get("sessionGroup")(102, 104, "click")));
  A.setValue("cmp-a", "102"); A.setValue("cmp-b", "104");
  const T = A.get("I18N.t");
  const text = (axis) => { A.setValue("cmp-axis", axis); A.get("renderSessions()"); return String(A.cache.get("cmp-verdict").textContent); };
  ok("G12 duração: 'mais curto', não 'mais rápido'", text("hold_t1").includes(T("cmp.aShorter")) && !text("hold_t1").includes(T("cmp.aFaster")), text("hold_t1"));
  ok("G12 latência continua 'mais rápido'", text("click").includes(T("cmp.aFaster")));
  A.dispose();
}

/* 14: importar de novo não duplica */
{
  const A = createApp();
  await A.startOk("#ACK START 1");
  for (let i = 1; i <= 3; i++) A.pump(frame(0, 0, i, 1e6 + i, 1));
  await A.startOk("#ACK START 2");
  const json = A.get("allSessionsJson()");
  const r = A.get("importSessionsText")(json);
  ok("G14 já está no app: não entra", r.ok === 0 && r.dup === 1 && A.get("sessions.length") === 1, r);
  const j = JSON.parse(json); j.reports.push(j.reports[0]);
  const C = createApp();
  const q = C.get("importSessionsText")(JSON.stringify(j));
  ok("G14 repetida no mesmo arquivo", q.ok === 1 && q.dup === 1, q);
  j.reports[1] = JSON.parse(JSON.stringify(j.reports[0])); j.reports[1].axes.click.readings[1].latency_ns++;
  ok("G14 leituras diferentes entram", C.get("importSessionsText")(JSON.stringify(j)).ok === 1);
  A.dispose(); C.dispose();
}

/* 15: Limpar no meio da medição não traz a perda antiga de volta */
{
  const A = createApp();
  await A.startOk("#ACK START 4");
  A.pump(frame(0, 0, 1, 1e6, 4));
  A.feed(stat(4, { stall: 5 }));
  A.feed("#DET on=1 ok=1 lost=4 bad=0 gap=0 sess=4");
  A.click("btn-clear");
  A.feed(stat(4, { stall: 5 }));
  A.feed("#DET on=1 ok=1 lost=4 bad=0 gap=0 sess=4");
  ok("G15 perda antiga não volta", A.get("devInfo.stall_t0") === 0 && A.get("devInfo.det_lost") === 0 && A.get("dataWarnings()").length === 0);
  A.feed(stat(4, { stall: 6 }));
  ok("G15 perda nova aparece", A.get("devInfo.stall_t0") === 1);
  A.dispose();
}

/* 16: #ACK CONF atrasado (depois do tempo de espera) abre a sessão nova */
{
  const A = createApp();
  await A.startOk("#ACK START 1");
  A.pump(frame(0, 0, 1, 1e6, 1));
  A.setValue("cfg-holdoff", "150");
  const q = A.click("btn-apply"); await A.tick();
  const ack = A.confAck();
  await wait(80); await q;
  A.sent.length = 0;
  A.feed(ack); await A.tick();
  ok("G16 manda START", A.sent.includes("START"), A.sent);
  A.feed("#ACK START 2"); await A.tick();
  A.pump(frame(0, 0, 1, 2e6, 2));
  ok("G16 mede na sessão nova", A.get("running") === true && A.get("DATA.click.length") === 1 &&
     A.get("DATA.click[0].lat") === 2e6 && A.get("sessions.length") === 1 && A.get("sessionCfg.holdoff_us") === 150000);
  A.dispose();
}

/* dois #ACK CONF atrasados na mesma leitura: um START só, e a sessão grava */
{
  const A = createApp();
  await A.startOk("#ACK START 1");
  A.pump(frame(0, 0, 1, 1e6, 1));
  A.setValue("cfg-holdoff", "150");
  const q = A.click("btn-apply"); await A.tick();
  const ack1 = A.confAck();
  await wait(80); await q;
  A.setValue("cfg-holdoff", "160");
  A.sent.length = 0;
  const p = A.click("btn-start"); await A.tick();
  const two = [textPkt(ack1), textPkt(A.confAck())];
  A.pump(Uint8Array.from([...two[0], ...two[1]])); await A.tick();
  const n = A.sent.filter((x) => x === "START").length;
  for (let i = 0; i < n; i++) A.feed("#ACK START " + (2 + i));
  await p;
  A.pump(frame(0, 0, 1, 2e6, 1 + n));
  ok("G17 um START só", n === 1, A.sent);
  ok("G17 a sessão nova grava", A.get("running") === true && A.get("DATA.click.length") === 1);
  ok("G17 com a última configuração confirmada", A.get("sessionCfg.holdoff_us") === 160000, A.get("sessionCfg"));
  A.dispose();
}
/* START clicado duas vezes: vale a sessão do último ACK */
{
  const A = createApp();
  const p = A.click("btn-start"), q = A.click("btn-start"); await A.tick();
  A.feed(A.confAck()); A.feed(A.confAck()); await A.tick();
  A.feed("#ACK START 1"); await A.tick(); A.feed("#ACK START 2"); await p; await q;
  A.pump(frame(0, 0, 1, 1e6, 1)); A.pump(frame(0, 0, 1, 2e6, 2));
  ok("G17 START duplo grava a sessão 2", A.get("DATA.click.length") === 1 && A.get("DATA.click[0].lat") === 2e6, A.sent);
  A.dispose();
}

/* presets com o modo h ligado */
{
  const A = createApp();
  const f = (id) => A.get(`document.getElementById('${id}')`);
  for (const id of ["cfg-mode", "cfg-holdoff", "cfg-t0pull", "cfg-edge"]) A.setValue(id, undefined);
  f("cfg-holdoff").value = "200"; f("cfg-mode").value = "h"; A.get("onModeChange()");
  A.get("applyPreset")("key");
  f("cfg-mode").value = "c"; A.get("onModeChange()");
  ok("G18 modo h, preset de tecla e volta: 200 ms", Number(f("cfg-holdoff").value) === 200, f("cfg-holdoff").value);
  f("cfg-mode").value = "h"; A.get("onModeChange()");
  A.get("applyPreset")("optical");
  ok("G18 preset óptico no modo h: holdoff de tecla", Number(f("cfg-holdoff").value) === 10 && f("cfg-preset").value === "optical",
     [f("cfg-holdoff").value, f("cfg-preset").value]);
  f("cfg-mode").value = "c"; A.get("onModeChange()");
  ok("G18 e volta a 200", Number(f("cfg-holdoff").value) === 200);
  A.get("applyPreset")("key"); A.get("applyPreset")("fita");
  ok("G18 preset de clique: 200", Number(f("cfg-holdoff").value) === 200);
  A.dispose();
}

/* 10: cada variante do Makefile do CH32 tem os próprios objetos e saída */
{
  const mk = src("firmware-ch32v307/Makefile");
  ok("G10 objetos e saída por variante", /%\$\(VARIANT\)\.o: %\.c/.test(mk) && /^TARGET\s*=.*\$\(VARIANT\)/m.test(mk));
  /* o build.ps1 não pode deixar objetos de uma variante com o nome dos da normal */
  const ps = src("firmware-ch32v307/build.ps1");
  ok("G19 build.ps1: objetos com o nome da variante", (ps.match(/-replace '\\\.[cS]\$', "\$VARIANT\.o"/g) || []).length === 2);
}

done();
