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

done();
