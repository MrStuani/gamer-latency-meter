/* Medidor de Latência — a diferença entre dois mouses é real? (fase D1)
 *
 * Intervalo de confiança de 95% da diferença das medianas (B − A) por
 * bootstrap, com gerador de semente fixa: os mesmos dados dão sempre o mesmo
 * resultado.
 *
 * Cada vez que se religa a placa ou se recoloca o mouse surge um deslocamento
 * próprio daquela montagem. Reamostrar só cliques soltos ignora isso e dá um
 * intervalo estreito demais. Por isso o bootstrap é em dois níveis: primeiro
 * sorteia sessões inteiras (com reposição), depois cliques dentro de cada uma.
 * O valor de um lado é a média das medianas das suas sessões; com uma sessão
 * de cada lado, é a diferença das medianas.
 *
 * Mediana de uma reamostra sem sortear n cliques: se U(1..n) são n sorteios
 * uniformes ordenados, U(k) segue Beta(k, n−k+1). A k-ésima menor de uma
 * reamostra da sessão é então ordenada[ceil(u·n) − 1], com u ~ Beta(k, n−k+1).
 * É exato e custa O(1) por sessão, mesmo com 100 mil amostras.
 *
 * Script clássico (escopo global, como os outros do app) e módulo CommonJS
 * para os testes em node. Sem dependências.
 */
"use strict";

const Compare = (() => {
  const ITER = 2000, SEED = 0x5eed1;

  /* mulberry32: pequeno, rápido e repetível. Devolve [0, 1). */
  function rng(seed) {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /* Normal padrão (Box–Muller). */
  function normal(r) {
    let u = 0;
    while (u === 0) u = r();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * r());
  }

  /* Gamma(shape ≥ 1, 1), Marsaglia–Tsang. */
  function gamma(r, shape) {
    const d = shape - 1 / 3, c = 1 / Math.sqrt(9 * d);
    for (;;) {
      let x, v;
      do { x = normal(r); v = 1 + c * x; } while (v <= 0);
      v = v * v * v;
      const u = r();
      if (u < 1 - 0.0331 * x * x * x * x) return d * v;
      if (Math.log(u) < 0.5 * x * x + d * (1 - v + Math.log(v))) return d * v;
    }
  }

  function beta(r, a, b) {
    const x = gamma(r, a);
    return x / (x + gamma(r, b));
  }

  /* Mediana (a de baixo, quando n é par) de uma lista já ordenada. */
  const KTH = (n) => (n + 1) >> 1;
  const median = (s) => s[KTH(s.length) - 1];

  /* Mediana de uma reamostra (com reposição) da sessão ordenada s. */
  function resampledMedian(r, s) {
    const n = s.length;
    if (n === 1) return s[0];
    const k = KTH(n);
    const i = Math.ceil(beta(r, k, n - k + 1) * n) - 1;
    return s[i < 0 ? 0 : i >= n ? n - 1 : i];
  }

  const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;

  /* Valor de um lado numa iteração: sessões sorteadas, mediana reamostrada de
     cada uma, média. Com m sessões o bootstrap da média encolhe a variância
     por (m − 1)/m (com 5 sessões, o intervalo cobria ~88% em vez de 95%):
     o desvio em torno do centro é expandido por √(m/(m − 1)). */
  function sideDraw(r, side, center) {
    const m = side.length;
    let acc = 0;
    for (let j = 0; j < m; j++) acc += resampledMedian(r, side[Math.floor(r() * m)]);
    const v = acc / m;
    return m > 1 ? center + (v - center) * Math.sqrt(m / (m - 1)) : v;
  }

  const sortedCopy = (a) => Float64Array.from(a).sort();

  /* a, b: listas de sessões; cada sessão é uma lista de latências (qualquer
     ordem; se opts.sorted, já em ordem crescente). Sessões vazias são
     ignoradas. opts: floor (mesma unidade dos dados; |B − A| menor é empate),
     seed, iter, pool (true = junta tudo numa sessão só: o método ingênuo, só
     para teste e comparação).
     Devolve null sem dados dos dois lados; senão
     { diff, lo, hi, verdict: "a"|"b"|"tie", byFloor, sessionsA, sessionsB, single }. */
  function diffOfMedians(a, b, opts = {}) {
    const prep = (side) => {
      let list = side.filter((s) => s && s.length);
      if (opts.pool && list.length) list = [[].concat(...list.map((s) => Array.from(s)))];
      return list.map((s) => (opts.sorted && !opts.pool ? s : sortedCopy(s)));
    };
    const A = prep(a), B = prep(b);
    if (!A.length || !B.length) return null;
    const iter = opts.iter || ITER, floor = Math.abs(opts.floor || 0);
    const r = rng(opts.seed === undefined ? SEED : opts.seed);
    const cA = mean(A.map(median)), cB = mean(B.map(median));
    const d = new Float64Array(iter);
    for (let i = 0; i < iter; i++) d[i] = sideDraw(r, B, cB) - sideDraw(r, A, cA);
    d.sort();
    const q = (p) => d[Math.min(iter - 1, Math.max(0, Math.floor(p * iter)))];
    const lo = q(0.025), hi = q(0.975);
    const diff = cB - cA;
    const zeroIn = lo <= 0 && hi >= 0;
    const byFloor = !zeroIn && Math.abs(diff) < floor;
    const verdict = zeroIn || byFloor ? "tie" : diff > 0 ? "a" : "b";
    return { diff, lo, hi, verdict, byFloor, sessionsA: A.length, sessionsB: B.length,
             single: A.length === 1 || B.length === 1 };
  }

  return { diffOfMedians, rng, normal, beta, median, resampledMedian, ITER, SEED };
})();

if (typeof module === "object" && module.exports) module.exports = Compare;
