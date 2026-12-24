/* Medidor de Latência — fase B da revisão: dados errados sem aviso
   (node tests/fase_b.test.mjs). Cada item roda num app novo (tests/lib/app-sandbox.mjs).
   Cobre o lado do app. O lado do Pico (número de sessão no frame em B2,
   RXSTALL por SM em B5) fica em firmware-rp2350/main.c, que ainda não tem teste no PC. */

import { createApp, checker, frame, frames, textPkt } from "./lib/app-sandbox.mjs";
const join = (...parts) => Uint8Array.from(parts.flatMap((p) => [...p]));

const { ok, done } = checker();
const MS = 1000000;   // 1 ms em ns

/* ---------- B1: mudar a configuração no meio da medição ---------- */
{
  const A = createApp();
  A.setValue("cfg-edge", "f");
  await A.startOk();
  for (let i = 1; i <= 10; i++) A.pump(frame(0, 0, i, 800000));

  /* "Aplicar" com outra borda: guarda a sessão atual e abre outra, como o START */
  A.setValue("cfg-edge", "r");
  A.sent.length = 0;
  const p = A.click("btn-apply");
  await A.tick(); A.feed(A.confAck());
  await A.tick();
  ok("B1 config diferente envia START depois do CONF", A.sent[0].startsWith("CONF") && A.sent[1] === "START", A.sent);
  A.feed("#ACK START");
  await p;
  ok("B1 config diferente guarda a sessão anterior", A.get("sessions.length") === 1 &&
     A.get("sessions[0].data.click.length") === 10, A.get("sessions.length"));
  ok("B1 sessão guardada fica com a borda de descida", A.get("sessions[0] && sessions[0].cfg.edge") === "f",
     A.get("sessions[0] && sessions[0].cfg"));
  ok("B1 sessão nova começa vazia, com a borda de subida",
     A.get("DATA.click.length") === 0 && A.get("sessionCfg.edge") === "r", [A.get("DATA.click.length"), A.get("sessionCfg")]);
  ok("B1 relatório da sessão nova não declara as amostras antigas", A.report().j.axes.click.samples === 0,
     A.report().j.axes.click.samples);

  /* "Aplicar" com a mesma configuração: nada muda */
  for (let i = 1; i <= 3; i++) A.pump(frame(0, 0, i, 800000));
  A.sent.length = 0;
  const q = A.click("btn-apply");
  await A.tick(); A.feed(A.confAck());
  await A.tick(); await q;
  ok("B1 config igual não envia START", !A.sent.includes("START"), A.sent);
  ok("B1 config igual não abre sessão", A.get("sessions.length") === 1 && A.get("DATA.click.length") === 3,
     [A.get("sessions.length"), A.get("DATA.click.length")]);
  A.dispose();
}

/* ---------- B2: frames da medição anterior na sessão nova ---------- */
{
  const A = createApp();
  await A.startOk("#ACK START 1");
  for (let i = 1; i <= 5; i++) A.pump(frame(0, 0, i, 800000, 1));

  /* START com a medição rodando: frames da sessão 1 ainda no anel do Pico */
  const p = A.click("btn-start");
  await A.tick(); A.feed(A.confAck());
  await A.tick();
  A.pump(frame(0, 0, 6, 9990000, 1));          /* antigo, antes do ACK */
  A.feed("#ACK START 2");
  await p;
  A.pump(frame(0, 0, 7, 9990000, 1));          /* antigo, depois do ACK */
  A.pump(frame(0, 0, 1, 700000, 2));
  A.pump(frame(0, 0, 2, 700000, 2));
  const lats = A.get("DATA.click").map((s) => s.lat);
  ok("B2 frames antigos (antes e depois do ACK) são descartados", !lats.includes(9990000), lats);
  ok("B2 só frames da sessão 2 entram", lats.length === 2 && lats.every((l) => l === 700000), lats);
  ok("B2 frame descartado não vira perda nem amostra", A.get("stCounters.total") === 2 && A.get("stCounters.lost") === 0,
     A.get("stCounters"));
  A.dispose();

  /* ACK e frames novos na mesma leitura da serial: os frames não se perdem */
  const S = createApp();
  const ps = S.click("btn-start");
  await S.tick(); S.feed(S.confAck());
  await S.tick();
  S.pump(join(frame(0, 0, 9, 9990000, 4), textPkt("#ACK START 5"), frame(0, 0, 1, 700000, 5), frame(0, 0, 2, 700000, 5)));
  await ps;
  ok("B2 frames logo depois do ACK, no mesmo bloco, entram", S.get("DATA.click.length") === 2 &&
     S.get("DATA.click").every((s) => s.lat === 700000), S.get("DATA.click").map((s) => s.lat));
  S.dispose();

  /* firmware v2.0.x: "#ACK START" sem número e f[3] sempre 0 */
  const O = createApp();
  await O.startOk("#ACK START");
  for (let i = 1; i <= 3; i++) O.pump(frame(0, 0, i, 800000, 0));
  ok("B2 firmware v2.0.x continua funcionando", O.get("DATA.click.length") === 3, O.get("DATA.click.length"));
  O.dispose();
}

/* ---------- B3: amostras depois do STOP ---------- */
{
  const A = createApp();
  await A.startOk();
  for (let i = 1; i <= 3; i++) A.pump(frame(0, 0, i, 800000));
  A.sent.length = 0;
  const p = A.click("btn-stop");
  await A.tick();
  ok("B3 STOP é enviado", A.sent[0] === "STOP", A.sent);
  A.pump(frame(0, 0, 4, 800000));              /* antes do ACK: válido */
  A.feed("#ACK STOP");
  await p; await A.tick();
  A.pump(frame(0, 0, 5, 800000));              /* depois do ACK: descartado */
  ok("B3 frame antes do ACK STOP é aceito", A.get("DATA.click").some((s) => s.seq === 4), A.get("DATA.click.length"));
  ok("B3 frame depois do ACK STOP é descartado", !A.get("DATA.click").some((s) => s.seq === 5), A.get("DATA.click.length"));
  ok("B3 STAT final depois do ACK STOP", A.sent.includes("STAT"), A.sent);
  A.dispose();

  /* ACK STOP e frame atrasado na mesma leitura: o frame não entra */
  const S = createApp();
  await S.startOk();
  const ps = S.click("btn-stop");
  await S.tick();
  S.pump(join(frame(0, 0, 1, 800000), textPkt("#ACK STOP"), frame(0, 0, 2, 800000)));
  await ps;
  ok("B3 frame depois do ACK STOP, no mesmo bloco, é descartado",
     S.get("DATA.click").map((s) => s.seq).join() === "1", S.get("DATA.click").map((s) => s.seq));
  S.dispose();

  /* STOP sem resposta: aparece no log, sem rejeição solta */
  const N = createApp();
  await N.startOk();
  let unhandled = null;
  const onRej = (e) => { unhandled = e; };
  process.on("unhandledRejection", onRej);
  await N.click("btn-stop");
  await new Promise((r) => setTimeout(r, 120));
  process.off("unhandledRejection", onRej);
  ok("B3 STOP sem resposta aparece como erro no log",
     N.logs().some((l) => l.cls === "e" && l.text.includes("STOP")), N.logs().slice(0, 3));
  ok("B3 STOP sem resposta não deixa rejeição sem tratamento", unhandled === null, String(unhandled));
  N.dispose();
}

/* ---------- B4: mais de 4000 amostras ---------- */
{
  const A = createApp();
  await A.startOk();
  const list = [];
  for (let i = 1; i <= 6000; i++) list.push([0, 0, i, i <= 2000 ? 2 * MS : MS]);
  A.pump(frames(list));
  const r = A.report();
  ok("B4 6000 amostras ficam todas", r.j.axes.click.samples === 6000, r.j.axes.click.samples);
  ok("B4 p99 conta as 2000 primeiras (2 ms)", r.j.axes.click.stats.p99 === 2 * MS, r.j.axes.click.stats.p99);
  ok("B4 TXT cita as 6000", /6[.,\u00a0\u202f ]?000/.test(r.txt), r.txt.match(/Amostras.*/)?.[0]);
  A.dispose();

  /* 100 mil: nada some, e redesenhar sem amostra nova não reordena tudo */
  const B = createApp();
  await B.startOk();
  const big = [];
  for (let i = 1; i <= 100000; i++) big.push([0, 0, i, MS + (i % 1000)]);
  B.pump(frames(big));
  ok("B4 100 mil amostras no relatório", B.report().j.axes.click.samples === 100000, B.report().j.axes.click.samples);
  B.get(`(() => {
    globalThis.__bigSorts = 0;
    const wrap = (proto) => { const o = proto.sort; proto.sort = function (...a) { if (this.length >= 10000) __bigSorts++; return o.apply(this, a); }; };
    wrap(Array.prototype); wrap(Object.getPrototypeOf(Float64Array.prototype));
  })()`);
  const redrawNow = () => B.get("lastRedraw = 0; lastSessRender = 0; redraw()");
  redrawNow();                                  /* pode calcular uma vez */
  B.get("__bigSorts = 0");
  const t = Date.now();
  for (let i = 0; i < 5; i++) redrawNow();
  ok("B4 redesenho sem amostra nova não ordena as 100 mil", B.get("__bigSorts") === 0, B.get("__bigSorts"));
  ok("B4 5 redesenhos com 100 mil amostras em menos de 250 ms", Date.now() - t < 250, Date.now() - t);
  B.dispose();

  /* se ainda houver corte, aparece em todos os formatos */
  const C = createApp();
  await C.startOk();
  const max = C.get("MAX_SAMPLES");
  C.get(`for (let i = 1; i <= ${max + 10}; i++) handleFrame({ type: 0, mode: 0, seq: i, t0: 0, t1: 0, lat: ${MS} })`);
  const rc = C.report();
  const cutMsg = C.get("I18N.t")("rep.cut", { n: 10 });
  ok("B4 texto de corte existe no i18n", cutMsg !== "rep.cut" && cutMsg.includes("10"), cutMsg);
  ok("B4 JSON informa o corte", rc.j.axes.click.cut === 10, rc.j.axes.click.cut);
  ok("B4 corte no TXT, MD e CSV", [rc.txt, rc.md, rc.csv].every((s) => s.includes(cutMsg)), cutMsg);
  C.get("refreshStats()");
  const warn = C.cache.get("data-warn");
  ok("B4 corte na tela", !warn.classList.contains("hidden") && String(warn.textContent).includes(cutMsg),
     String(warn.textContent));
  C.dispose();
}

/* ---------- B5: contadores de perda do firmware ---------- */
{
  const A = createApp();
  await A.startOk();
  A.pump(frame(0, 0, 1, MS));
  A.feed("#STAT run=1 mode=c ok=1 timeouts=0 drops=0 order=0 stray=0 bounce=3 fifo_full=1 ring_ovf=2 hz=150000000");
  const d = A.get("devInfo");
  ok("B5 STAT lê bounce, fifo_full e ring_ovf", d.bounce === 3 && d.fifo_full === 1 && d.ring_ovf === 2, d);
  const r = A.report();
  ok("B5 JSON exporta os três", r.j.counters.bounce === 3 && r.j.counters.fifo_full === 1 && r.j.counters.ring_ovf === 2,
     r.j.counters);
  const alert = A.get("I18N.t")("rep.lossAlert");
  ok("B5 alerta de perda existe no i18n", alert !== "rep.lossAlert", alert);
  ok("B5 alerta no TXT, MD e CSV", [r.txt, r.md, r.csv].every((s) => s.includes(alert)), alert);
  const nErr = A.logs().filter((l) => l.cls === "e").length;
  ok("B5 alerta no log", nErr >= 1, A.logs().slice(0, 3));
  A.feed("#STAT run=1 mode=c ok=1 timeouts=0 drops=0 order=0 stray=0 bounce=3 fifo_full=1 ring_ovf=2 hz=150000000");
  ok("B5 STAT automático repetido não repete o alerta", A.logs().filter((l) => l.cls === "e").length === nErr, A.logs().slice(0, 3));

  A.get("refreshStats()");
  const warn = A.cache.get("data-warn");
  ok("B5 alerta na tela", !warn.classList.contains("hidden") && String(warn.textContent).includes(alert), String(warn.textContent));
  const tile = String(A.get('$("st-devloss").textContent'));
  ok("B5 tile mostra repique e perdas", tile === "3 / 3", tile);

  /* STAT automático com o START pendente ainda traz os contadores da medição anterior */
  const P = createApp();
  await P.startOk();
  const pp = P.click("btn-start");
  await P.tick(); P.feed(P.confAck());
  await P.tick();
  P.feed("#STAT run=1 mode=c ok=9 timeouts=0 drops=0 order=5 stray=0 bounce=0 fifo_full=0 ring_ovf=7 hz=150000000");
  P.feed("#ACK START");
  await pp;
  ok("B5 STAT com START pendente não vai para a sessão nova", P.get("devInfo.ring_ovf") === 0 && P.get("devInfo.order") === 0,
     P.get("devInfo"));
  P.dispose();

  /* sem perda: sem alerta */
  const Z = createApp();
  await Z.startOk();
  Z.feed("#STAT run=1 mode=c ok=0 timeouts=0 drops=0 order=0 stray=0 bounce=0 fifo_full=0 ring_ovf=0 hz=150000000");
  const rz = Z.report();
  const alertZ = Z.get("I18N.t")("rep.lossAlert");
  ok("B5 sem perda, sem alerta no relatório", alertZ !== "rep.lossAlert" && !rz.txt.includes(alertZ), alertZ);
  Z.dispose();
  A.dispose();
}

/* ---------- revisão: casos do /code-review ---------- */
{
  /* START sem ACK a tempo: o Pico pode ter começado. O app, que considera a
     medição parada, manda STOP para os dois concordarem. */
  const A = createApp();
  A.sent.length = 0;
  const p = A.click("btn-start");
  await A.tick(); A.feed(A.confAck());
  await p;                                     /* o START estoura o replyTimeoutMs */
  await A.tick();
  ok("R1 START sem ACK: app parado e STOP enviado", A.get("running") === false && A.sent.includes("STOP"), A.sent);
  A.dispose();

  /* Aplicar outra config com a medição rodando: o Pico já mede com ela depois
     do #ACK CONF. Um frame que chega junto não pode ir para a sessão antiga. */
  const B = createApp();
  await B.startOk("#ACK START 1");
  for (let i = 1; i <= 3; i++) B.pump(frame(0, 0, i, 800000, 1));
  B.setValue("cfg-edge", "r");
  const q = B.click("btn-apply");
  await B.tick();
  B.pump(join(textPkt(B.confAck()), frame(0, 0, 4, 5 * MS, 1)));
  await B.tick(); B.feed("#ACK START 2");
  await q;
  const old = B.get("sessions[0] ? sessions[0].data.click.map((s) => s.lat) : []");
  ok("R2 frame com a config nova não entra na sessão antiga", old.length === 3 && !old.includes(5 * MS), old);
  ok("R2 nem na sessão nova (número antigo)", !B.get("DATA.click").some((s) => s.lat === 5 * MS), B.get("DATA.click.length"));
  B.dispose();

  /* STAT logo depois do ACK, antes de o core 1 zerar os contadores: o
     firmware v2.1.0 informa a sessão no STAT e o app ignora a de outro número. */
  const C = createApp();
  await C.startOk("#ACK START 2");
  C.feed("#STAT run=1 mode=c ok=9 timeouts=0 drops=0 order=4 stray=0 bounce=0 fifo_full=0 ring_ovf=3 stall_t0=0 stall_t1=0 sess=1 hz=150000000");
  ok("R3 STAT de outra sessão não muda os contadores", C.get("devInfo.ring_ovf") === 0 && C.get("devInfo.order") === 0, C.get("devInfo"));
  ok("R3 STAT de outra sessão não alerta",
     !C.logs().some((l) => l.text.startsWith(C.get("I18N.t")("rep.lossAlert"))), C.logs().slice(0, 2));
  C.feed("#STAT run=1 mode=c ok=1 timeouts=0 drops=0 order=1 stray=0 bounce=0 fifo_full=0 ring_ovf=0 stall_t0=0 stall_t1=0 sess=2 hz=150000000");
  ok("R3 STAT da sessão certa é lido", C.get("devInfo.order") === 1, C.get("devInfo"));
  C.dispose();
}

/* ---------- B6: frame perdido no começo ---------- */
{
  const A = createApp();
  await A.startOk("#ACK START 1");
  A.pump(frame(0, 0, 5, MS, 1));
  ok("B6 primeiro seq 5 depois do START conta 4 perdidos", A.get("stCounters.lost") === 4, A.get("stCounters"));

  /* depois de "Limpar" no meio da medição o próximo seq é desconhecido */
  A.click("btn-clear");
  A.pump(frame(0, 0, 50, MS, 1));
  ok("B6 depois de Limpar o primeiro seq não conta perda", A.get("stCounters.lost") === 0, A.get("stCounters"));
  A.pump(frame(0, 0, 52, MS, 1));
  ok("B6 depois de Limpar um buraco conta", A.get("stCounters.lost") === 1, A.get("stCounters"));
  A.dispose();

  /* firmware v2.0.x: sem número de sessão, um frame antigo pode chegar depois do
     ACK com seq alto; contar perda a partir de 1 inventaria centenas */
  const O = createApp();
  await O.startOk("#ACK START");
  O.pump(frame(0, 0, 900, MS, 0));
  ok("B6 firmware v2.0.x: primeiro seq desconhecido", O.get("stCounters.lost") === 0, O.get("stCounters"));
  O.dispose();
}

done();
