/* Medidor de Latência — fase D da revisão: comparar mouses com método
   (node tests/fase_d.test.mjs). Cada item roda num app novo (tests/lib/app-sandbox.mjs). */

import { createApp, checker, frame, frames, src } from "./lib/app-sandbox.mjs";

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
  ok("D3 JSON report@2", r.j.schema === "gamer-latency-meter/report@2", r.j.schema);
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

done();
