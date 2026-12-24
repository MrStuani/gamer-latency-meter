/* Medidor de Latência — fase D da revisão: comparar mouses com método
   (node tests/fase_d.test.mjs). Cada item roda num app novo (tests/lib/app-sandbox.mjs). */

import { createApp, checker, frame, src } from "./lib/app-sandbox.mjs";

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

done();
