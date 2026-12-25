/* Medidor de Latência — fase D da revisão: comparar mouses com método
   (node tests/fase_d.test.mjs). Cada item roda num app novo (tests/lib/app-sandbox.mjs). */

import { createApp, checker, frame, frames, src, fakeIndexedDB } from "./lib/app-sandbox.mjs";

const { ok, done } = checker();

/* ---------- D3: o relatório diz o que foi medido ---------- */
{
  const A = createApp();
  await A.startOk("#ACK START 1");
  for (let i = 1; i <= 3; i++) A.pump(frame(0, 0, i, 900000, 1));
  const cur = A.get("currentSession.id");
  const set = (k, v) => A.get("setSessionMeta")(cur, k, v);
  ok("D3 campo conhecido aceito", set("mouse", "  Mouse <X>  ") === true);
  set("mouse_firmware", "1.2.3"); set("polling", "8000 Hz"); set("switch_mode", "óptico");
  set("t0_source", "fita no botão"); set("translator", "CH32 v1.1.0 bInterval"); set("note", "mesa de vidro");
  ok("D3 campo desconhecido recusado", set("cor", "azul") === false);
  ok("D3 texto aparado e limitado", A.get("currentSession.meta.mouse") === "Mouse <X>" &&
     (set("note", "x".repeat(500)), A.get("currentSession.meta.note").length === 200), A.get("currentSession.meta"));
  set("note", "mesa de vidro");

  const r = A.report();
  ok("D3 JSON report@3", r.j.schema === "gamer-latency-meter/report@3", r.j.schema);
  ok("D3 JSON leva os campos", r.j.meta && r.j.meta.mouse === "Mouse <X>" && r.j.meta.mouse_firmware === "1.2.3" &&
     r.j.meta.polling === "8000 Hz" && r.j.meta.switch_mode === "óptico" && r.j.meta.t0_source === "fita no botão" &&
     r.j.meta.translator === "CH32 v1.1.0 bInterval" && r.j.meta.note === "mesa de vidro", r.j.meta);
  ok("D3 TXT e CSV levam mouse e observação",
     [r.txt, r.csv].every((s) => s.includes("Mouse <X>") && s.includes("mesa de vidro")));
  ok("D3 MD leva os campos, com < > escapados", r.md.includes("Mouse \\<X\\>") && r.md.includes("mesa de vidro"));
  ok("D3 rótulo traduzido no TXT", r.txt.includes(A.get("I18N.t")("what.mouse")), A.get("I18N.t")("what.mouse"));

  /* campo vazio: null no JSON, ausente no TXT */
  set("switch_mode", "");
  const r2 = A.report();
  ok("D3 campo vazio vira null", r2.j.meta.switch_mode === null, r2.j.meta);
  ok("D3 campo vazio não aparece no TXT", !r2.txt.includes(A.get("I18N.t")("what.switchMode")));

  /* START: a sessão guardada fica com os campos; a nova herda (mesmo mouse, em geral) */
  await A.startOk("#ACK START 2");
  ok("D3 sessão guardada leva os campos", A.get("sessions[0].meta.mouse") === "Mouse <X>", A.get("sessions[0].meta"));
  ok("D3 sessão nova herda os campos", A.get("currentSession.meta.mouse") === "Mouse <X>");
  A.get("setSessionMeta")(A.get("currentSession.id"), "mouse", "Mouse Y");
  ok("D3 mudar a nova não mexe na guardada", A.get("sessions[0].meta.mouse") === "Mouse <X>");
  ok("D3 dá para editar a guardada", A.get("setSessionMeta")(A.get("sessions[0].id"), "note", "outra") === true &&
     A.get("sessions[0].meta.note") === "outra");

  A.get("lastSessRender = 0; renderSessions()");
  const html = String(A.cache.get("sess-rows").innerHTML);
  ok("D3 tabela mostra o mouse, escapado", html.includes("Mouse &lt;X&gt;") && !html.includes("<X>"), html.slice(0, 300));
  ok("D3 formulário na página", ["mouse", "mouse_firmware", "polling", "switch_mode", "t0_source", "translator", "note"]
     .every((k) => new RegExp(`id="meta-${k}"`).test(src("index.html"))));
  A.dispose();
}

/* ---------- D4: parar sozinho após N amostras válidas ---------- */
{
  const A = createApp();
  A.setValue("cfg-target", "5");
  await A.startOk("#ACK START 1");
  A.pump(frames([[0, 0, 1, 900000, 1], [0, 0, 2, 900000, 1]]));
  A.get("refreshStats()");
  ok("D4 progresso n / N", String(A.cache.get("st-count").textContent) === "2 / 5", A.cache.get("st-count").textContent);
  ok("D4 ainda medindo", A.get("running") === true && !A.sent.includes("STOP"));
  /* timeout e drop não são amostras válidas */
  A.pump(frames([[1, 0, 3, 0, 1], [3, 0, 4, 0, 1]]));
  ok("D4 timeout/drop não contam", A.get("DATA.click.length") === 2 && !A.sent.includes("STOP"));
  /* a 5ª chega junto com mais duas na mesma leitura: fica com 5 exatas */
  A.pump(frames([5, 6, 7, 8, 9].map((s) => [0, 0, s, 900000, 1])));
  ok("D4 exatamente N amostras", A.get("DATA.click.length") === 5, A.get("DATA.click.length"));
  await A.tick();
  ok("D4 manda STOP", A.sent.includes("STOP"), A.sent);
  A.feed("#ACK STOP");
  await A.tick(5);
  ok("D4 medição parada", A.get("running") === false);
  ok("D4 avisa no log", A.logs().some((l) => l.text === A.get("I18N.t")("log.autoStop", { n: 5 })), A.logs().slice(0, 4));
  A.get("refreshStats()");
  ok("D4 progresso final", String(A.cache.get("st-count").textContent) === "5 / 5");
  A.dispose();
}
{
  const A = createApp();          /* 0 = sem limite */
  A.setValue("cfg-target", "0");
  await A.startOk("#ACK START 1");
  A.pump(frames(Array.from({ length: 30 }, (_, i) => [0, 0, i + 1, 900000, 1])));
  await A.tick();
  A.get("refreshStats()");
  ok("D4 0 = sem limite", A.get("DATA.click.length") === 30 && !A.sent.includes("STOP") && A.get("running"));
  ok("D4 sem limite mostra só n", String(A.cache.get("st-count").textContent) === "30");
  A.dispose();
}
{
  const A = createApp();          /* conta só o eixo em teste */
  A.setValue("cfg-mode", "m");
  A.setValue("cfg-target", "2");
  await A.startOk("#ACK START 1");
  A.pump(frames([[0, 0, 1, 900000, 1], [0, 0, 2, 900000, 1], [0, 0, 3, 900000, 1], [0, 1, 4, 900000, 1]]));
  await A.tick();
  ok("D4 cliques não contam no eixo de movimento", !A.sent.includes("STOP") && A.get("DATA.click.length") === 3);
  A.pump(frame(0, 1, 5, 900000, 1));
  await A.tick();
  ok("D4 para no 2º movimento", A.sent.includes("STOP") && A.get("DATA.motion.length") === 2);
  A.dispose();
}
{
  const A = createApp();          /* valor inválido = sem limite; campo na página */
  A.setValue("cfg-target", "-3");
  ok("D4 negativo = 0", A.get("targetSamples()") === 0);
  A.setValue("cfg-target", "abc");
  ok("D4 texto = 0", A.get("targetSamples()") === 0);
  A.setValue("cfg-target", "999999999");
  ok("D4 limitado a MAX_SAMPLES", A.get("targetSamples()") === A.get("MAX_SAMPLES"));
  ok("D4 campo na página", /id="cfg-target"/.test(src("index.html")));
  A.dispose();
}

/* ---------- D1: comparação com intervalo de confiança ---------- */
{
  const A = createApp();
  /* 3 sessões do mouse X (~1 ms) e 2 do Y (~1,3 ms), guardadas */
  A.get(`(() => {
    const mk = (id, mouse, base) => ({ id, name: "", meta: { ...emptyMeta(), mouse }, cfg: null, startedAt: 0, elapsedMs: 0,
      data: { click: Array.from({ length: 200 }, (_, i) => ({ seq: i + 1, lat: base + ((i * 7919) % 1000) * 100 })), motion: [] },
      counters: {}, dev: {} });
    sessions.push(mk(101, "X", 1e6), mk(102, "X", 1.01e6), mk(103, "X", 0.99e6), mk(104, "Y", 1.3e6), mk(105, "Y", 1.31e6),
                  mk(106, "", 1e6));
  })()`);
  const ids = (a) => Array.from(a).join();
  ok("D1 grupo = sessões do mesmo mouse", ids(A.get("sessionGroup")(101, 104, "click")) === "101,102,103");
  ok("D1 grupo do outro lado", ids(A.get("sessionGroup")(104, 101, "click")) === "104,105");
  ok("D1 mesmo mouse dos dois lados (A contra A): não junta", ids(A.get("sessionGroup")(101, 102, "click")) === "101");
  ok("D1 sem mouse: só a sessão", ids(A.get("sessionGroup")(106, 104, "click")) === "106");
  A.get("currentSession.meta.mouse = 'Y'");
  ok("D1 sessão sem amostras fica de fora", ids(A.get("sessionGroup")(104, 101, "click")) === "104,105");

  const g = A.get("compareVerdict")(101, 104, "click", { group: true, floorNs: 0 });
  ok("D1 agrupado: 3 x 2 sessões, A mais rápido", g.sessionsA === 3 && g.sessionsB === 2 && g.verdict === "a" &&
     !g.single, g);
  const s = A.get("compareVerdict")(101, 104, "click", { group: false, floorNs: 0 });
  ok("D1 sem agrupar: uma sessão de cada lado", s.single === true && s.verdict === "a", s);
  ok("D1 piso grande vira empate", A.get("compareVerdict")(101, 104, "click", { group: false, floorNs: 1e9 }).verdict === "tie");
  ok("D1 tabela de métricas junta o grupo",
     A.get("compareSessions")([101, 102, 103], [104, 105], "click").find((r) => r.key === "n").a === 600);

  A.setValue("cmp-a", "101"); A.setValue("cmp-b", "104");
  A.get("document.getElementById('cmp-group').checked = true");
  A.get("renderSessions()");
  const T = A.get("I18N.t");
  let v = String(A.cache.get("cmp-verdict").textContent);
  ok("D1 veredito na tela", v.includes(T("cmp.aFaster")) && v.includes(T("cmp.groups", { a: 3, b: 2 })), v);
  ok("D1 com 2–9 sessões avisa que o intervalo é estreito", String(A.cache.get("cmp-warn").textContent) === T("cmp.few") &&
     !A.cache.get("cmp-warn").classList.contains("hidden"));
  A.get("document.getElementById('cmp-group').checked = false");
  A.get("renderSessions()");
  ok("D1 uma sessão de cada lado: aviso de montagem", String(A.cache.get("cmp-warn").textContent) === T("cmp.single"));

  /* piso: usar a diferença atual (A contra A) */
  const d = A.get("compareVerdict")(101, 104, "click", { group: false, floorNs: 0 }).diff;
  A.get("useFloor()");
  ok("D1 usar |B − A| como piso (µs)", Number(A.cache.get("cmp-floor").value) === Math.round(Math.abs(d) / 100) / 10,
     [A.cache.get("cmp-floor").value, d]);
  A.setValue("cmp-floor", String(Math.abs(d) / 1000 + 1));
  A.get("renderSessions()");
  v = String(A.cache.get("cmp-verdict").textContent);
  ok("D1 abaixo do piso: empate", v.includes(T("cmp.tieFloor", { f: A.get("fmtUs")((Math.abs(d) / 1000 + 1) * 1000) })), v);
  ok("D1 controles na página", ["cmp-group", "cmp-floor", "btn-floor", "cmp-verdict", "cmp-warn"]
     .every((id) => new RegExp(`id="${id}"`).test(src("index.html"))));
  ok("D1 compare.js carregado pela página", /<script src="compare.js"><\/script>/.test(src("index.html")));
  A.dispose();
}

/* ---------- D2: exportar, importar e guardar sessões ---------- */
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
{
  const disk = new Map();
  const A = createApp({ indexedDB: fakeIndexedDB(disk) });
  await wait(20);
  const T = A.get("I18N.t");
  ok("D2 IndexedDB disponível", A.get("Store.ok") === true &&
     String(A.cache.get("sess-store").textContent) === T("sess.storeOn"), A.cache.get("sess-store").textContent);

  /* duas sessões medidas, a primeira com nome e campos */
  await A.startOk("#ACK START 1");
  for (let i = 1; i <= 5; i++) A.pump(frame(0, 0, i, 1000000 + i * 1000, 1));
  A.get("renameSession")(A.get("currentSession.id"), "Mouse <b>A</b>");
  A.get("setSessionMeta")(A.get("currentSession.id"), "mouse", "X \"1\"");
  await A.startOk("#ACK START 2");
  for (let i = 1; i <= 3; i++) A.pump(frame(0, 0, i, 2000000, 2));
  await A.startOk("#ACK START 3");
  await A.get("storeFlush()");
  ok("D2 sessões guardadas no IndexedDB", disk.get("sessions").size === 2, disk.get("sessions").size);

  /* exportar uma sessão: um report@2 com as leituras */
  const sid = A.get("sessions[0].id");
  const one = JSON.parse(A.get("sessionJson")(sid));
  ok("D2 exportar uma sessão = report@3", one.schema === "gamer-latency-meter/report@3" && one.session === "Mouse <b>A</b>" &&
     one.axes.click.readings.length === 5 && one.meta.mouse === "X \"1\"", one.schema);
  const all = JSON.parse(A.get("allSessionsJson()"));
  ok("D2 exportar todas = sessions@1 com as guardadas", all.schema === "gamer-latency-meter/sessions@1" &&
     all.reports.length === 2 && all.reports[1].axes.click.readings.length === 3, all.reports && all.reports.length);
  A.get("document.getElementById('io-sess').value = '" + sid + "'");
  A.setValue("io-sess", String(sid));
  const nDl = A.downloads.length;
  A.click("btn-sess-export");
  ok("D2 botão exporta um arquivo", A.downloads.length === nDl + 1);
  A.click("btn-sess-export-all");
  ok("D2 botão exporta todas", A.downloads.length === nDl + 2);

  /* recarregar a página: um app novo com o mesmo "disco" */
  const B = createApp({ indexedDB: fakeIndexedDB(disk) });
  await wait(20);
  ok("D2 sessões voltam ao recarregar", B.get("sessions.length") === 2 &&
     B.get("sessions[0].name") === "Mouse <b>A</b>" && B.get("sessions[0].data.click.length") === 5 &&
     B.get("sessions[0].meta.mouse") === "X \"1\"", B.get("sessions.map((s) => [s.name, s.data.click.length])"));
  ok("D2 ids sem colisão com a sessão atual", new Set(B.get("sessionList().map((s) => s.id)")).size === 3);
  B.get("lastSessRender = 0; renderSessions()");
  const html = String(B.cache.get("sess-rows").innerHTML);
  ok("D2 nome restaurado aparece escapado", html.includes("Mouse &lt;b&gt;A&lt;/b&gt;") && !html.includes("<b>"));

  /* importar o que A exportou: round trip */
  const C = createApp();
  await wait(5);
  const r = C.get("importSessionsText")(A.get("allSessionsJson()"));
  ok("D2 importar todas", r.ok === 2 && r.bad === 0 && C.get("sessions.length") === 2, r);
  const p50 = (app, i) => app.get("Report.statsOf")(app.get(`sessions[${i}].data.click`)).p50;
  ok("D2 round trip mantém amostras, nome, campos e config", p50(C, 0) === p50(A, 0) &&
     C.get("sessions[0].name") === "Mouse <b>A</b>" && C.get("sessions[0].meta.mouse") === "X \"1\"" &&
     C.get("sessions[0].cfg.holdoff_us") === A.get("sessions[0].cfg.holdoff_us") &&
     C.get("sessions[0].cfg.mode") === "c", [p50(C, 0), p50(A, 0)]);
  /* outra medição: a mesma seria ignorada como repetida (fase_g, G14) */
  let nVar = 0;
  const variant = (j) => { j.axes.click.readings[0].latency_ns += ++nVar; return j; };
  const other = () => variant(JSON.parse(A.get("sessionJson")(sid)));
  ok("D2 importar um report@3 solto", C.get("importSessionsText")(JSON.stringify(other())).ok === 1 &&
     C.get("sessions.length") === 3);
  /* report@1 (sem meta) continua sendo lido */
  const old = other();
  old.schema = "gamer-latency-meter/report@1"; delete old.meta;
  ok("D2 lê report@1", C.get("importSessionsText")(JSON.stringify(old)).ok === 1 &&
     C.get("sessions[3].meta.mouse") === "");
  ok("D2 log conta importadas", C.logs().some((l) => l.text === T("log.imported", { ok: 1, bad: 0 })));

  /* arquivos ruins: recusados, nada muda */
  const n0 = C.get("sessions.length");
  const bad = (txt) => C.get("importSessionsText")(txt);
  ok("D2 JSON quebrado", bad("{ nao é json").ok === 0 && bad("{ nao é json").error === true);
  ok("D2 schema desconhecido", bad(JSON.stringify({ schema: "outro@1" })).ok === 0);
  const evil = JSON.parse(A.get("sessionJson")(sid));
  evil.axes.click.readings[0].latency_ns = "1e6<script>";
  ok("D2 leitura não numérica recusa o relatório", bad(JSON.stringify(evil)).bad === 1);
  const evil2 = JSON.parse(A.get("sessionJson")(sid));
  evil2.config.mode = "<img src=x onerror=alert(1)>";
  ok("D2 config inválida recusa o relatório", bad(JSON.stringify(evil2)).bad === 1);
  const mixed = JSON.parse(A.get("allSessionsJson()"));
  variant(mixed.reports[0]);
  mixed.reports[1].axes = "nada";
  ok("D2 pacote com um ruim: importa o bom, conta o ruim", (() => { const x = bad(JSON.stringify(mixed)); return x.ok === 1 && x.bad === 1; })());
  ok("D2 só o bom entrou", C.get("sessions.length") === n0 + 1);
  const evil3 = other();
  evil3.session = "<img src=x onerror=alert(1)>" + "y".repeat(100);
  evil3.meta.note = "<script>alert(1)</script>";
  C.get("importSessionsText")(JSON.stringify(evil3));
  C.get("lastSessRender = 0; renderSessions()");
  const h3 = String(C.cache.get("sess-rows").innerHTML);
  ok("D2 texto importado escapado e limitado", !h3.includes("<img") && h3.includes("&lt;img") &&
     C.get("sessions[sessions.length - 1].name").length === 40, h3.slice(-400));

  /* apagar: uma e todas, também no disco */
  await B.get("storeFlush()");
  B.get("deleteSession")(B.get("sessions[0].id"));
  await B.get("storeFlush()");
  ok("D2 apagar uma sessão", B.get("sessions.length") === 1 && disk.get("sessions").size === 1);
  ok("D2 a sessão atual não se apaga", B.get("deleteSession")(B.get("currentSession.id")) === false);
  B.get("forgetSessions()");
  await B.get("storeFlush()");
  ok("D2 apagar todas", B.get("sessions.length") === 0 && disk.get("sessions").size === 0);
  [A, B, C].forEach((x) => x.dispose());
}
{
  /* navegador sem IndexedDB ou bloqueado: segue em memória e avisa */
  for (const idb of [undefined, { open() { throw new Error("SecurityError"); } }]) {
    const A = createApp(idb ? { indexedDB: idb } : {});
    await wait(10);
    const T = A.get("I18N.t");
    ok("D2 sem armazenamento: avisa", A.get("Store.ok") === false &&
       String(A.cache.get("sess-store").textContent) === T("sess.storeOff") &&
       A.logs().some((l) => l.text === T("sess.storeOff")));
    await A.startOk("#ACK START 1");
    A.pump(frame(0, 0, 1, 1000000, 1));
    await A.startOk("#ACK START 2");
    await A.get("storeFlush()");
    ok("D2 sem armazenamento: sessões em memória", A.get("sessions.length") === 1);
    A.dispose();
  }
}

done();
