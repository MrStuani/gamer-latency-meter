/* Medidor de Latência — gráficos (dispersão e histograma) em canvas.
   Script clássico (sem módulos ES). */

"use strict";

const cssVar = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

/* ============================ gráficos ============================ */
function drawScatter() {
  const cvs = $("chart-main");
  const ctx = cvs.getContext("2d");
  const W = cvs.width, H = cvs.height;
  ctx.clearRect(0, 0, W, H);

  const arr = DATA[currentMode()];
  const n = arr.length;
  if (!n) return;

  const use = arr.slice(-MAX_SAMPLES);
  let min = Infinity, max = -Infinity;
  for (const s of use) { if (s.lat < min) min = s.lat; if (s.lat > max) max = s.lat; }
  const span = (max - min) || 1;
  const padT = 8, padB = 22, padL = 48;

  // grid — mesma regra de unidade do relatório: µs abaixo de 1 ms, ms acima.
  // As casas decimais seguem o passo da grade, para rótulos vizinhos não saírem iguais.
  const u = Report.unitOf(max);
  const step = span / 4 / u.div;
  const digits = step >= 1 ? 0 : step >= 0.1 ? 1 : 2;
  ctx.strokeStyle = cssVar("--grid");
  ctx.fillStyle = cssVar("--mut");
  ctx.font = "10px monospace";
  for (let i = 0; i <= 4; i++) {
    const y = padT + (i / 4) * (H - padT - padB);
    ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(W - 6, y); ctx.stroke();
    const v = max - (i / 4) * span;
    ctx.fillText(Report.num(v / u.div, digits) + " " + u.label, 2, y + 3);
  }

  const xFor = (i) => padL + (i / Math.max(1, use.length - 1)) * (W - padL - 6);
  const yFor = (v) => padT + (1 - (v - min) / span) * (H - padT - padB);

  ctx.fillStyle = cssVar("--acc");
  ctx.beginPath();
  for (let i = 0; i < use.length; i++) {
    ctx.moveTo(xFor(i) + 1, yFor(use[i].lat));
    ctx.arc(xFor(i), yFor(use[i].lat), 1.6, 0, 6.2832);
  }
  ctx.fill();

  // média móvel
  ctx.strokeStyle = cssVar("--acc2");
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  const WINDOW = 64;
  for (let i = 0; i < use.length; i++) {
    let s = 0, c = 0;
    for (let j = Math.max(0, i - WINDOW); j <= i; j++) { s += use[j].lat; c++; }
    const mx = xFor(i), my = yFor(s / c);
    i === 0 ? ctx.moveTo(mx, my) : ctx.lineTo(mx, my);
  }
  ctx.stroke();
}

function drawHistogram() {
  const cvs = $("chart-hist");
  const ctx = cvs.getContext("2d");
  const W = cvs.width, H = cvs.height;
  ctx.clearRect(0, 0, W, H);

  const arr = DATA[currentMode()].slice(-256);
  const n = arr.length;
  if (!n) return;
  let min = Infinity, max = -Infinity;
  for (const s of arr) { if (s.lat < min) min = s.lat; if (s.lat > max) max = s.lat; }
  const span = (max - min) || 1;
  const BINS = 40;
  const counts = new Array(BINS).fill(0);
  for (const s of arr) counts[Math.min(BINS - 1, Math.floor(((s.lat - min) / span) * BINS))]++;
  const peak = Math.max(...counts);
  const bw = W / BINS;

  ctx.fillStyle = cssVar("--acc");
  for (let i = 0; i < BINS; i++) {
    const h = (counts[i] / peak) * (H - 24);
    ctx.fillRect(i * bw + 1, H - h, bw - 2, h);
  }
}
