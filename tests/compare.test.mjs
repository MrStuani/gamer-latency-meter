/* Medidor de Latência — compare.js: a diferença entre dois mouses é real? (D1)
   node tests/compare.test.mjs */

import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const C = require("../compare.js");

let pass = 0, fail = 0;
const ok = (name, cond, got) => {
  if (cond) { pass++; return; }
  fail++;
  console.error("FAIL " + name + (got === undefined ? "" : "\n      " + JSON.stringify(got)));
};

/* Latências sintéticas em ns: assimétricas à direita, como as reais. */
const gen = (r, n, mu, sd) => Array.from({ length: n }, () => mu + sd * Math.abs(C.normal(r)) + sd * 0.3 * C.normal(r));
const verdicts = (seeds, mk, opts) => {
  const v = { tie: 0, a: 0, b: 0 };
  for (let s = 1; s <= seeds; s++) v[C.diffOfMedians(...mk(C.rng(1000 + s)), opts).verdict]++;
  return v;
};

/* ---------- peças ---------- */
{
  const r1 = C.rng(7), r2 = C.rng(7);
  ok("rng repetível", Array.from({ length: 5 }, r1).join() === Array.from({ length: 5 }, r2).join());
  const r = C.rng(3);
  const xs = Array.from({ length: 20000 }, () => C.beta(r, 3, 5));
  const m = xs.reduce((a, b) => a + b, 0) / xs.length;
  ok("beta(3,5) tem média 3/8", Math.abs(m - 0.375) < 0.01, m);
  ok("mediana de baixo", C.median([1, 2, 3, 4]) === 2 && C.median([5]) === 5 && C.median([1, 2, 3]) === 2);
  /* a mediana reamostrada tem a distribuição da mediana de uma reamostra de verdade */
  const s = Float64Array.from({ length: 101 }, (_, i) => i);
  const rr = C.rng(11), N = 4000;
  let viaBeta = 0, direct = 0;
  for (let i = 0; i < N; i++) {
    viaBeta += C.resampledMedian(rr, s);
    const re = Array.from({ length: 101 }, () => s[Math.floor(rr() * 101)]).sort((a, b) => a - b);
    direct += re[50];
  }
  ok("mediana via Beta = mediana de uma reamostra", Math.abs(viaBeta / N - direct / N) < 1, [viaBeta / N, direct / N]);
}

/* ---------- casos básicos ---------- */
{
  ok("sem dados = null", C.diffOfMedians([], [[1]]) === null && C.diffOfMedians([[]], [[1]]) === null);
  const r = C.rng(5);
  const A = [gen(r, 300, 1e6, 1e5)], B = [gen(r, 300, 1e6, 1e5)];
  const x = C.diffOfMedians(A, B), y = C.diffOfMedians(A, B);
  ok("mesmo resultado a cada chamada (semente fixa)", x.lo === y.lo && x.hi === y.hi && x.diff === y.diff, [x, y]);
  ok("intervalo em volta da diferença", x.lo <= x.diff && x.diff <= x.hi, x);
  ok("uma sessão de cada lado é marcada", x.single === true && x.sessionsA === 1 && x.sessionsB === 1);
  const z = C.diffOfMedians([[3, 1, 2]], [[13, 11, 12]], { iter: 200 });
  ok("diferença das medianas, B − A", z.diff === 10 && z.verdict === "a", z);
  ok("B mais rápido", C.diffOfMedians([[13, 11, 12]], [[3, 1, 2]], { iter: 200 }).verdict === "b");
  const f = C.diffOfMedians([[3, 1, 2]], [[13, 11, 12]], { iter: 200, floor: 20 });
  ok("diferença menor que o piso é empate", f.verdict === "tie" && f.byFloor === true, f);
  ok("piso menor não muda nada", C.diffOfMedians([[3, 1, 2]], [[13, 11, 12]], { iter: 200, floor: 5 }).verdict === "a");
  const g = C.diffOfMedians([[1, 2], [3, 4]], [[5, 6], [7, 8]], { iter: 200 });
  ok("várias sessões contadas", g.sessionsA === 2 && g.sessionsB === 2 && g.single === false, g);
}

/* ---------- D1: os três testes pedidos ---------- */
{
  /* dados iguais: empate em ~95% das sementes */
  const v = verdicts(200, (r) => [[gen(r, 500, 1e6, 1e5)], [gen(r, 500, 1e6, 1e5)]]);
  ok("dados iguais: empate em 90–99% das sementes", v.tie >= 180 && v.tie <= 198, v);

  /* diferença conhecida (+50 µs, espalhamento 100 µs): encontrada */
  let found = 0, inside = 0;
  for (let s = 1; s <= 50; s++) {
    const r = C.rng(5000 + s);
    const x = C.diffOfMedians([gen(r, 500, 1e6, 1e5)], [gen(r, 500, 1.05e6, 1e5)]);
    if (x.verdict === "a") found++;
    if (x.lo <= 5e4 && 5e4 <= x.hi) inside++;
  }
  ok("diferença de 50 µs encontrada (A mais rápido) em todas", found === 50, found);
  ok("o intervalo contém os 50 µs em ≥ 90%", inside >= 45, inside);

  /* sessões com deslocamento sorteado de montagem (30 µs), mesmo mouse dos dois lados */
  const blocks = (r) => Array.from({ length: 5 }, () => gen(r, 300, 1e6 + 3e4 * C.normal(r), 2e4));
  const h = verdicts(200, (r) => [blocks(r), blocks(r)]);
  ok("deslocamentos de montagem: vencedor falso em ≤ 15%", h.a + h.b <= 30, h);
  /* o mesmo com cliques soltos (o método ingênuo) erra muito: por isso as sessões */
  const p = verdicts(200, (r) => [blocks(r), blocks(r)], { pool: true });
  ok("cliques soltos dariam vencedor falso em ≥ 50%", p.a + p.b >= 100, p);
}

console.log((fail ? "FALHOU " : "ok ") + pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
