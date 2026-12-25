/* Medidor de Latência — gráficos (dispersão e histograma) em canvas.
   Script clássico (sem módulos ES). */

"use strict";

const cssVar = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

/* ============================ gráficos ============================ */
/* O gráfico desenha no máximo PLOT_MAX pontos; a estatística usa todas as
   amostras. Acima disso, cada grupo de amostras vira o seu mínimo e o seu
   máximo, na ordem em que vieram: os picos continuam visíveis. */
const PLOT_MAX = 2000, MA_WINDOW = 64;

function plotPoints(arr) {
  const n = arr.length, pts = [];
  const k = Math.max(1, Math.ceil(n / (PLOT_MAX / 2)));
  if (k === 1) { for (let i = 0; i < n; i++) pts.push([i, arr[i].lat]); return pts; }
  for (let i = 0; i < n; i += k) {
    let lo = i, hi = i;
    const end = Math.min(n, i + k);
    for (let j = i + 1; j < end; j++) {
      if (arr[j].lat < arr[lo].lat) lo = j;
      if (arr[j].lat > arr[hi].lat) hi = j;
    }
    if (lo === hi) pts.push([lo, arr[lo].lat]);
    else for (const j of lo < hi ? [lo, hi] : [hi, lo]) pts.push([j, arr[j].lat]);
  }
  return pts;
}

/* Média móvel das últimas MA_WINDOW + 1 amostras, em O(n), com até PLOT_MAX pontos. */
function movingAvg(arr) {
  const n = arr.length, step = Math.max(1, Math.ceil(n / PLOT_MAX)), out = [];
  let sum = 0;
  for (let i = 0; i < n; i++) {
    sum += arr[i].lat;
    if (i > MA_WINDOW) sum -= arr[i - MA_WINDOW - 1].lat;
    if (i % step === 0 || i === n - 1) out.push([i, sum / Math.min(i + 1, MA_WINDOW + 1)]);
  }
  return out;
}

function drawScatter() {
  const cvs = $("chart-main");
  const ctx = cvs.getContext("2d");
  const W = cvs.width, H = cvs.height;
  ctx.clearRect(0, 0, W, H);

  const arr = viewSamples(DATA, currentMode());
  const n = arr.length;
  if (!n) return;

  let min = Infinity, max = -Infinity;
  for (let i = 0; i < n; i++) { const v = arr[i].lat; if (v < min) min = v; if (v > max) max = v; }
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

  const xFor = (i) => padL + (i / Math.max(1, n - 1)) * (W - padL - 6);
  const yFor = (v) => padT + (1 - (v - min) / span) * (H - padT - padB);

  ctx.fillStyle = cssVar("--acc");
  ctx.beginPath();
  for (const [i, v] of plotPoints(arr)) {
    ctx.moveTo(xFor(i) + 1, yFor(v));
    ctx.arc(xFor(i), yFor(v), 1.6, 0, 6.2832);
  }
  ctx.fill();

  // média móvel
  ctx.strokeStyle = cssVar("--acc2");
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  movingAvg(arr).forEach(([i, v], k) => (k === 0 ? ctx.moveTo(xFor(i), yFor(v)) : ctx.lineTo(xFor(i), yFor(v))));
  ctx.stroke();
}

function drawHistogram() {
  const cvs = $("chart-hist");
  const ctx = cvs.getContext("2d");
  const W = cvs.width, H = cvs.height;
  ctx.clearRect(0, 0, W, H);

  const arr = viewSamples(DATA, currentMode()).slice(-256);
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
