/* Medidor de Latência RP2350 — geração de relatórios legíveis (sem dependências). */

"use strict";

/* ============================ rótulos ============================ */
/* en-US até as chaves rep.* chegarem ao i18n.js (fallback automático). */
const REP_DEFAULTS = {
  "rep.title": "MOUSE LATENCY REPORT",
  "rep.titleHold": "HOLD DURATION REPORT",
  "metric.hold_t1": "Reported hold (T1)",
  "metric.hold_t0": "Physical hold (T0)",
  "metric.press": "Press latency",
  "metric.release": "Release latency",
  "cfg.mode.h": "Hold duration (T0 + T1_CLICK, both edges)",
  "cfg.holdmax.label": "Longest hold (ms)",
  "rep.axis.click": "CLICK (T1_CLICK)",
  "rep.axis.motion": "MOTION (T1_MOTION)",
  "rep.noData": "no samples in this axis",
  "rep.date": "Date",
  "rep.session": "Session",
  "rep.firmware": "Firmware",
  "rep.config": "Config",
  "rep.clock": "Clock",
  "rep.resolution": "Resolution",
  "rep.elapsed": "Elapsed",
  "rep.samples": "Samples",
  "rep.discarded": "Discarded",
  "rep.summary": "Summary",
  "rep.distribution": "Distribution",
  "rep.worst": "Worst {n} samples",
  "rep.amp": "{n} samples",
  "rep.unit": "Unit",
  "rep.min": "minimum",
  "rep.p50": "median",
  "rep.mean": "mean",
  "rep.p95": "p95",
  "rep.p99": "p99",
  "rep.max": "maximum",
  "rep.std": "std deviation",
  "rep.seq": "seq",
  "rep.latency": "latency",
  "rep.timeouts": "timeouts",
  "rep.drops": "drops",
  "rep.order": "order",
  "rep.stray": "stray",
  "rep.lost": "lost",
  "rep.corrupt": "corrupted",
  "rep.unknown": "unknown",
  "rep.col.axis": "axis",
  "rep.detail": "Report detail (UART)",
  "rep.guessed": "{n} sample(s) with a guessed report layout: dx/dy are not reliable and the motion filter skips them",
  "rep.filterOn": "motion filter |d| {min}\u2013{max}: {n} of {all} samples (only samples with report detail)",
  "what.mouse": "Mouse",
  "what.mouseFirmware": "Mouse firmware",
  "what.polling": "Polling rate",
  "what.switchMode": "Switch mode",
  "what.t0Source": "T0 taken from",
  "what.translator": "Translator firmware / mode",
  "what.note": "Note",

  "cfg.t0pull.label": "T0 pull / physical",
  "cfg.t0pull.f": "float (no pull)",
  "cfg.t0pull.up": "pull-up (action drives T0 low)",
  "cfg.t0pull.down": "pull-down (action drives T0 high)",
  "cfg.edge.label": "T0 edge (\"action\")",
  "cfg.edge.r": "rising",
  "cfg.edge.f": "falling",
  "cfg.mode.label": "Axis under test",
  "cfg.mode.c": "Click (T1_CLICK)",
  "cfg.mode.m": "Motion (T1_MOTION)",
  "cfg.holdoff.label": "Holdoff (ms)",
  "cfg.timeout.label": "Timeout / watchdog (\u00b5s)",
  "cfg.rest.label": "T0 rest before re-arm (ms)",
  "cfg.quiet.label": "T1 quiet before T0 (ms)"
};

const Report = (() => {
  const US_DIV = 1000, MS_DIV = 1e6, NO = "\u2014", RULE = 60, BINS = 20, WORST = 20, BAR = 30;
  const EXT = { txt: "txt", md: "md", csv: "csv", json: "json" };
  /* O que foi medido (D3): texto livre, tudo opcional. Chave do JSON -> rótulo. */
  const META = [["mouse", "what.mouse"], ["mouse_firmware", "what.mouseFirmware"],
                ["polling", "what.polling"], ["switch_mode", "what.switchMode"],
                ["t0_source", "what.t0Source"], ["translator", "what.translator"],
                ["note", "what.note"]];
  const META_KEYS = META.map(([k]) => k);
  const META_MAX = 200;
  /* Texto de um campo: uma linha, sem espaços nas pontas, no máximo META_MAX. */
  /* F3: filtro de movimento { min, max } em contagens, max(|dx|, |dy|). Sem
     detalhe a amostra não entra (não dá para saber o tamanho). */
  const filterOn = (f) => Boolean(f && (f.min !== null && f.min !== undefined || f.max !== null && f.max !== undefined));
  function inFilter(r, f) {
    if (r.dx === undefined || r.dx === null || r.guess) return false;   /* layout adivinhado não serve de filtro */
    const d = Math.max(Math.abs(r.dx), Math.abs(r.dy));
    return (f.min === null || f.min === undefined || d >= f.min) && (f.max === null || f.max === undefined || d <= f.max);
  }
  const hasDetail = (arr) => arr.some((r) => r.dx !== undefined && r.dx !== null);
  const metaClean = (v) => String(v == null ? "" : v).replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, META_MAX);
  const MIME = {
    txt: "text/plain;charset=utf-8",
    md: "text/markdown;charset=utf-8",
    csv: "text/csv;charset=utf-8",
    json: "application/json;charset=utf-8"
  };

  /* ============================ rótulos ============================ */
  function label(key, vars) {
    let s;
    const table = (typeof I18N_STRINGS !== "undefined" && typeof I18N !== "undefined")
      ? I18N_STRINGS[I18N.lang] : null;
    const en = (typeof I18N_STRINGS !== "undefined") ? I18N_STRINGS.en : null;
    if (table && table[key] !== undefined) s = table[key];
    else if (en && en[key] !== undefined) s = en[key];
    else s = REP_DEFAULTS[key];
    if (s === undefined) return key;
    if (vars) for (const k of Object.keys(vars)) s = s.split("{" + k + "}").join(String(vars[k]));
    return s;
  }

  /* ============================ números ============================ */
  /* A exibição segue o idioma da UI (vírgula em pt/de/es/fr/it/ru). O dado cru
     — coluna do CSV e números do JSON — mantém o ponto: é o que esses formatos
     exigem para continuar legível por máquina. useGrouping:false é de propósito:
     latência nunca passa de 1000, e "10.000 amostras" colado num fórum
     internacional se lê como dez vírgula zero. */
  const NUM_LOCALE = {
    en: "en", pt: "pt-BR", es: "es", fr: "fr", de: "de",
    it: "it", zh: "zh-CN", ja: "ja", ko: "ko", ru: "ru"
  };
  const NF = new Map();

  function numLocale() {
    const code = (typeof I18N !== "undefined" && I18N.lang) ? I18N.lang : "en";
    return NUM_LOCALE[code] || "en";
  }

  function num(v, digits) {
    if (typeof Intl === "undefined" || !Intl.NumberFormat) return v.toFixed(digits);
    const key = numLocale() + ":" + digits;
    let f = NF.get(key);
    if (!f) {
      f = new Intl.NumberFormat(numLocale(), {
        minimumFractionDigits: digits, maximumFractionDigits: digits, useGrouping: false
      });
      NF.set(key, f);
    }
    return f.format(v);
  }

  const numRaw = (v, digits) => v.toFixed(digits);

  /* ============================ latência ============================ */
  function latency(ns) {
    if (ns === null || ns === undefined || !isFinite(ns)) return NO;
    /* modo h: a latência de soltura pode ser negativa */
    if (Math.abs(ns) < MS_DIV) { const v = ns / US_DIV; return num(v, Math.abs(v) < 100 ? 2 : 1) + " \u00b5s"; }
    return num(ns / MS_DIV, 2) + " ms";
  }

  function unitOf(refNs) {
    return (refNs !== null && refNs !== undefined && isFinite(refNs) && Math.abs(refNs) < MS_DIV)
      ? { suffix: "us", div: US_DIV, label: "\u00b5s" }
      : { suffix: "ms", div: MS_DIV, label: "ms" };
  }

  /* cru: coluna de dados do CSV e campos numéricos do JSON. */
  const raw = (ns, u) => (ns / u.div).toFixed(2);
  /* exibição: rótulo de faixa do histograma em .txt/.md. */
  const rawView = (ns, u) => num(ns / u.div, 2);

  /* ============================ estatísticas ============================ */
  function quantile(sorted, q) {
    const n = sorted.length;
    if (!n) return null;
    let i = Math.ceil(q * n) - 1;
    if (i < 0) i = 0;
    if (i > n - 1) i = n - 1;
    return sorted[i];
  }

  function statsOf(arr) {
    const n = arr.length;
    if (!n) return null;
    const v = new Array(n);
    let min = Infinity, max = -Infinity, sum = 0;
    for (let i = 0; i < n; i++) {
      const x = arr[i].lat;
      v[i] = x;
      if (x < min) min = x;
      if (x > max) max = x;
      sum += x;
    }
    v.sort((a, b) => a - b);
    const mean = sum / n;
    let s2 = 0;
    for (let i = 0; i < n; i++) s2 += (v[i] - mean) ** 2;
    return {
      n, min, max, mean,
      p50: quantile(v, 0.5), p95: quantile(v, 0.95), p99: quantile(v, 0.99),
      std: Math.sqrt(s2 / n),
      first: arr[0].lat, last: arr[n - 1].lat
    };
  }

  function histogram(arr, bins, topNs) {
    const n = arr.length;
    if (!n) return [];
    let min = Infinity, max = -Infinity;
    for (const s of arr) { if (s.lat < min) min = s.lat; if (s.lat > max) max = s.lat; }
    const top = (topNs === undefined || topNs === null || topNs < min) ? max : topNs;
    const span = top - min;
    if (span <= 0) return [{ lo: min, hi: top, count: n }];
    const out = [];
    for (let i = 0; i < bins; i++) {
      const lo = min + (span * i) / bins, hi = min + (span * (i + 1)) / bins;
      let count = 0;
      for (const s of arr) if (s.lat >= lo && (i === bins - 1 ? true : s.lat < hi)) count++;
      out.push({ lo, hi, count });
    }
    return out;
  }

  /* ============================ contexto ============================ */
  function stamp(d) {
    const p = (x) => String(x).padStart(2, "0");
    return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) +
           " " + p(d.getHours()) + ":" + p(d.getMinutes()) + ":" + p(d.getSeconds());
  }

  function clock(ms) {
    if (!ms || ms < 0) return NO;
    const s = ms / 1000;
    return s < 90 ? num(s, 1) + " s" : num(s / 60, 1) + " min";
  }

  const shortAxis = (l) => l.replace(/\s*\(.*\)/, "");

  function configLines(cfg) {
    const c = cfg || {};
    const pick = (map, v) => (map[v] !== undefined ? map[v] : (v === undefined || v === null ? NO : v));
    return [
      [label("cfg.t0pull.label"), pick({
        f: label("cfg.t0pull.f"), up: label("cfg.t0pull.up"), down: label("cfg.t0pull.down")
      }, c.t0pull)],
      [label("cfg.edge.label"), pick({ r: label("cfg.edge.r"), f: label("cfg.edge.f") }, c.edge)],
      [label("cfg.mode.label"), pick({ c: label("cfg.mode.c"), m: label("cfg.mode.m"), h: label("cfg.mode.h") }, c.mode)],
      [label("cfg.holdoff.label"), (c.holdoff_ms === undefined ? NO : c.holdoff_ms)],
      [label("cfg.timeout.label"), (c.timeout_us === undefined ? NO : c.timeout_us)],
      [label("cfg.rest.label"), (c.rest_ms === undefined || c.rest_ms === null ? NO : c.rest_ms)],
      [label("cfg.quiet.label"), (c.quiet_ms === undefined || c.quiet_ms === null ? NO : c.quiet_ms)],
      ...(c.mode === "h" ? [[label("cfg.holdmax.label"), (c.hold_timeout_ms == null ? NO : c.hold_timeout_ms)]] : [])
    ];
  }

  function analyze(ctx) {
    const dev = ctx.dev || {}, cnt = ctx.counters || {}, c = ctx.config || {};
    /* Modo h (F4): as 4 métricas viram os eixos; senão, clique e movimento. */
    const holdRows = (ctx.data && ctx.data.hold) || [];
    const hold = holdRows.length > 0 || c.mode === "h";
    const HOLD = [["hold_t1", "holdT1", label("metric.hold_t1")], ["hold_t0", "holdT0", label("metric.hold_t0")],
                  ["press", "press", label("metric.press")], ["release", "release", label("metric.release")]];
    const axes = hold
      ? HOLD.map(([key, f, name]) => ({ key, label: name, data: holdRows.map((r) => ({ seq: r.seq, lat: r[f] })) }))
      : [{ key: "click", label: label("rep.axis.click"), data: (ctx.data && ctx.data.click) || [] },
         { key: "motion", label: label("rep.axis.motion"), data: (ctx.data && ctx.data.motion) || [] }];
    const filter = filterOn(ctx.filter) ? { min: ctx.filter.min ?? null, max: ctx.filter.max ?? null } : null;
    for (const x of axes) {
      /* x.all = todas (leituras do JSON); x.data = as da estatística */
      x.all = x.data;
      if (filter && x.key === "motion") x.data = x.all.filter((r) => inFilter(r, filter));
      x.detail = hasDetail(x.all);
      x.stats = statsOf(x.data);
      x.unit = unitOf(x.stats ? x.stats.p50 : 0);
      x.bins = histogram(x.data, BINS, x.stats ? x.stats.p99 : null);
      x.tailed = x.stats ? x.stats.max > x.stats.p99 : false;
      x.worst = x.data.slice().sort((p, q) => q.lat - p.lat).slice(0, WORST);
      x.peakCount = x.bins.reduce((m, b) => (b.count > m ? b.count : m), 0);
      x.cut = cnt["cut_" + (hold ? "hold" : x.key)] || 0;      /* amostras além do limite, fora da estatística */
    }
    /* Avisos que mudam a leitura do resultado: saem em todos os formatos. */
    const warnings = (hold ? axes.slice(0, 1) : axes).filter((x) => x.cut)
      .map((x) => (hold ? label("cfg.mode.h") : x.label) + ": " + label("rep.cut", { n: x.cut }));
    if (filter && !hold) {
      const m = axes.find((x) => x.key === "motion");
      warnings.push(label("rep.filterOn", { n: m.data.length, all: m.all.length,
        min: filter.min === null ? 0 : filter.min, max: filter.max === null ? "\u221e" : filter.max }));
    }
    const guessed = hold ? 0 : axes.reduce((n, x) => n + x.all.filter((r) => r.guess).length, 0);
    if (guessed) warnings.push(label("rep.guessed", { n: guessed }));
    const counters = {
      total: cnt.total || 0,
      timeouts: cnt.timeouts || 0,
      drops: cnt.drops || 0,
      order: dev.order || 0,
      stray: dev.stray || 0,
      bounce: dev.bounce || 0,
      lost: cnt.lost || 0,
      corrupt: cnt.corrupt || 0,
      fifo_full: dev.fifo_full || 0,
      ring_ovf: dev.ring_ovf || 0,
      stall_t0: dev.stall_t0 || 0,
      stall_t1: dev.stall_t1 || 0,
      detail: cnt.detail || 0,
      detail_ok: dev.det_ok || 0,
      detail_lost: dev.det_lost || 0,
      detail_bad: dev.det_bad || 0,
      detail_gap: dev.det_gap || 0
    };
    /* Detalhes (F3): só aparece quando o CH32 mandou algum. */
    const detailOn = Boolean(dev.det_on || counters.detail || axes.some((x) => x.detail));
    const detailLine = detailOn
      ? ["ok: " + counters.detail_ok, label("rep.lost") + ": " + counters.detail_lost,
         "crc: " + counters.detail_bad, "gap: " + counters.detail_gap].join("  \u00b7  ")
      : null;
    const LOSS = ["fifo_full", "ring_ovf", "stall_t0", "stall_t1"];
    const lossLine = LOSS.map((k) => k + ": " + counters[k]).join("  \u00b7  ");
    if (LOSS.some((k) => counters[k] > 0)) warnings.unshift(label("rep.lossAlert"));
    const discarded = [
      [label("rep.timeouts"), counters.timeouts],
      [label("rep.drops"), counters.drops],
      [label("rep.order"), counters.order],
      [label("rep.stray"), counters.stray],
      [label("rep.bounce"), counters.bounce],
      [label("rep.lost"), counters.lost],
      [label("rep.corrupt"), counters.corrupt]
    ];
    return {
      axes, counters, hold, holdRows,
      title: hold ? label("rep.titleHold") : label("rep.title"),
      when: (ctx.now instanceof Date) ? ctx.now : new Date(),
      lang: (typeof I18N !== "undefined" && I18N.lang) ? I18N.lang : "en",
      firmware: dev.ver || label("rep.unknown"),
      hz: dev.hz || null,
      resolution: dev.hz ? 2e9 / dev.hz : null,
      elapsed: ctx.elapsedMs || 0,
      session: ctx.sessionName || null,
      startedAt: ctx.startedAt || null,
      meta: META_KEYS.reduce((o, k) => { o[k] = metaClean(ctx.meta && ctx.meta[k]) || null; return o; }, {}),
      metaLines: META.filter(([k]) => ctx.meta && metaClean(ctx.meta[k]))
                     .map(([k, key]) => [label(key), metaClean(ctx.meta[k])]),
      cfg: c,
      cfgLines: configLines(c),
      discarded, warnings, lossLine, filter, detailLine,
      discardLine: discarded.map(([k, v]) => k + ": " + v).join("  \u00b7  "),
      sampleLine: axes.map((x) => shortAxis(x.label) + " " + (x.stats ? x.stats.n : 0)).join("  \u00b7  ")
    };
  }

  /* ============================ .txt ============================ */
  const pad = (k, v, w) => "  " + String(k).padEnd(w) + " " + String(v);
  const range = (b, u) => rawView(b.lo, u) + "\u2013" + rawView(b.hi, u);
  const binLabel = (b, x) => (x.tailed && b === x.bins[x.bins.length - 1]
    ? "\u2265 " + rawView(b.lo, x.unit) : range(b, x.unit));
  const widthOf = (rows) => Math.min(28, rows.reduce((m, [k]) => Math.max(m, String(k).length), 0));
  const ROWS = (s) => [[label("rep.min"), s.min], [label("rep.p50"), s.p50], [label("rep.mean"), s.mean],
                       [label("rep.p95"), s.p95], [label("rep.p99"), s.p99],
                       [label("rep.max"), s.max], [label("rep.std"), s.std]];

  function txtBuild(a) {
    const L = [];
    const eq = "\u2550".repeat(RULE), dash = "\u2500";
    L.push(eq, " " + a.title, eq);
    const head = [
      ...(a.session ? [[label("rep.session"), a.session]] : []),
      [label("rep.date"), stamp(a.when)],
      [label("rep.firmware"), a.firmware],
      [label("rep.clock"), a.hz ? (a.hz / 1e6) + " MHz" : NO],
      [label("rep.resolution"), a.resolution ? "~" + num(a.resolution, 1) + " ns" : NO],
      [label("rep.elapsed"), clock(a.elapsed)]
    ];
    const w = widthOf(head.concat(a.cfgLines, a.metaLines));
    for (const [k, v] of head) L.push(pad(k, v, w));
    L.push("");
    if (a.metaLines.length) {
      for (const [k, v] of a.metaLines) L.push(pad(k, v, w));
      L.push("");
    }
    for (const [k, v] of a.cfgLines) L.push(pad(k, v, w));
    L.push("");
    L.push(pad(label("rep.samples"), a.sampleLine, w));
    L.push(pad(label("rep.discarded"), a.discardLine, w));
    L.push(pad(label("rep.devLoss"), a.lossLine, w));
    if (a.detailLine) L.push(pad(label("rep.detail"), a.detailLine, w));
    for (const x of a.warnings) L.push("  \u26a0 " + x);

    for (const x of a.axes) {
      L.push("");
      const title = " " + x.label + " ";
      L.push(title + dash.repeat(Math.max(3, RULE - title.length)));
      if (!x.stats) { L.push("  " + label("rep.noData")); continue; }
      const s = x.stats;
      const rows = ROWS(s);
      const sw = widthOf(rows);
      L.push("  " + label("rep.summary") + "  (" + label("rep.amp", { n: s.n }) + ")");
      for (const [k, v] of rows) L.push(pad(k, latency(v), sw + 2));
      L.push("", "  " + label("rep.distribution") + "  (" + x.unit.label + ")");
      for (const b of x.bins) {
        if (!b.count) continue;
        const fill = Math.max(1, Math.round((b.count / x.peakCount) * BAR));
        L.push("    " + binLabel(b, x).padEnd(20) + "\u2588".repeat(fill).padEnd(BAR + 2) + b.count);
      }
      L.push("", "  " + label("rep.worst", { n: x.worst.length }));
      for (const r of x.worst) L.push("    #" + String(r.seq).padEnd(9) + latency(r.lat));
    }
    return L.join("\n") + "\n";
  }

  /* ============================ .md ============================ */
  function mdBuild(a) {
    const L = ["# " + a.title, ""];
    for (const [k, v] of [
      ...(a.session ? [[label("rep.session"), a.session]] : []),
      [label("rep.date"), stamp(a.when)],
      [label("rep.firmware"), a.firmware],
      [label("rep.elapsed"), clock(a.elapsed)]
    ]) L.push("- **" + k + ":** " + v);
    if (a.hz) {
      L.push("- **" + label("rep.clock") + ":** " + (a.hz / 1e6) + " MHz",
             "- **" + label("rep.resolution") + ":** ~" + num(a.resolution, 1) + " ns");
    }
    L.push("");
    if (a.metaLines.length) {
      for (const [k, v] of a.metaLines) L.push("- **" + k + ":** " + v.replace(/([\\`*_[\]<>|])/g, "\\$1"));
      L.push("");
    }
    for (const [k, v] of a.cfgLines) L.push("- **" + k + ":** " + v);
    L.push("");
    L.push("- **" + label("rep.samples") + ":** " + a.sampleLine);
    L.push("- **" + label("rep.discarded") + ":** " + a.discardLine);
    L.push("- **" + label("rep.devLoss") + ":** " + a.lossLine);
    if (a.detailLine) L.push("- **" + label("rep.detail") + ":** " + a.detailLine);
    for (const x of a.warnings) L.push("", "> \u26a0 " + x);

    for (const x of a.axes) {
      L.push("", "## " + x.label, "");
      if (!x.stats) { L.push("_" + label("rep.noData") + "_"); continue; }
      const s = x.stats;
      L.push("_" + label("rep.amp", { n: s.n }) + "_", "");
      L.push("| " + label("rep.summary") + " | " + label("rep.latency") + " |", "| :--- | ---: |");
      for (const [k, v] of ROWS(s)) L.push("| " + k + " | " + latency(v) + " |");
      L.push("", "### " + label("rep.distribution"), "",
        "| " + x.unit.label + " | " + label("rep.samples") + " |", "| :--- | ---: |");
      for (const b of x.bins) if (b.count) L.push("| " + binLabel(b, x) + " | " + b.count + " |");
      L.push("", "### " + label("rep.worst", { n: x.worst.length }), "",
        "| " + label("rep.seq") + " | " + label("rep.latency") + " |", "| ---: | ---: |");
      for (const r of x.worst) L.push("| " + r.seq + " | " + latency(r.lat) + " |");
    }
    return L.join("\n") + "\n";
  }

  /* ============================ .csv ============================ */
  function csvBuild(a) {
    const L = [];
    const quote = (v) => '"' + String(v).replace(/"/g, '""') + '"';
    const note = (k, v) => ("# " + k + (v === "" ? "" : ": " + v)).replace(/"/g, "'");
    L.push(note(a.title, ""));
    if (a.session) L.push(note(label("rep.session"), a.session));
    L.push(note(label("rep.date"), stamp(a.when)));
    L.push(note(label("rep.firmware"), a.firmware));
    if (a.hz) L.push(note(label("rep.clock"), (a.hz / 1e6) + " MHz"));
    for (const [k, v] of a.metaLines) L.push(note(k, v));
    L.push(note(label("rep.config"), a.cfgLines.map(([k, v]) => k + "=" + v).join(" | ")));
    L.push(note(label("rep.elapsed"), clock(a.elapsed)));
    L.push(note(label("rep.discarded"), a.discardLine.replace(/\s*·\s*/g, " · ")));
    L.push(note(label("rep.devLoss"), a.lossLine.replace(/\s*·\s*/g, " · ")));
    if (a.detailLine) L.push(note(label("rep.detail"), a.detailLine.replace(/\s*·\s*/g, " · ")));
    for (const x of a.warnings) L.push(("# \u26a0 " + x).replace(/"/g, "'"));
    for (const x of a.axes) {
      L.push("", note(label("rep.col.axis"), x.label + " (" + label("rep.unit") + ": " + x.unit.label + ")"));
      const s = x.stats;
      if (!s) { L.push("# " + label("rep.noData")); continue; }
      L.push(note(label("rep.summary"), [label("rep.amp", { n: s.n })]
        .concat(ROWS(s).map(([k, v]) => k + "=" + latency(v)))
        .join(" · ")));
      /* Coluna de dados em inglês fixo: dois usuários de idiomas diferentes geram
         o mesmo schema. Os rótulos humanos ficam nas linhas # acima. */
      /* dx/dy/buttons (F3) só no bloco que tem detalhe; vazio na amostra sem. */
      const det = x.detail;
      L.push(quote("sample") + "," + quote("seq") + "," + quote("latency_" + x.unit.suffix) +
             (det ? "," + quote("dx") + "," + quote("dy") + "," + quote("buttons") : ""));
      /* sample = posição no bloco (1..n); seq = número do firmware. */
      const cols = (r) => (!det ? "" : r.dx === undefined || r.dx === null ? ",,," : "," + r.dx + "," + r.dy + "," + r.btn);
      x.data.forEach((r, i) => L.push((i + 1) + "," + r.seq + "," + raw(r.lat, x.unit) + cols(r)));
    }
    return "\ufeff" + L.join("\n") + "\n";
  }

  /* ============================ .json ============================ */
  function jsonBuild(a) {
    const c = a.cfg, k = a.counters;
    const obj = {
      schema: "gamer-latency-meter/report@3",
      generated_at: a.when.toISOString(),
      language: a.lang,
      session: a.session,
      started_at: a.startedAt ? new Date(a.startedAt).toISOString() : null,
      meta: a.meta,
      firmware: a.firmware,
      clock_hz: a.hz,
      resolution_ns: (a.resolution === null ? null : Number(a.resolution.toFixed(2))),
      elapsed_ms: a.elapsed,
      config: {
        t0pull: c.t0pull || null, edge: c.edge || null, mode: c.mode || null,
        holdoff_ms: c.holdoff_ms ?? null, holdoff_us: c.holdoff_us ?? null,
        timeout_us: c.timeout_us ?? null,
        rest_us: c.rest_us ?? null, quiet_us: c.quiet_us ?? null,
        hold_timeout_us: c.hold_timeout_us ?? null
      },
      counters: { total: k.total, timeouts: k.timeouts, drops: k.drops, order: k.order, stray: k.stray,
                  bounce: k.bounce, lost: k.lost, corrupt: k.corrupt,
                  fifo_full: k.fifo_full, ring_ovf: k.ring_ovf, stall_t0: k.stall_t0, stall_t1: k.stall_t1,
                  detail: k.detail, detail_ok: k.detail_ok, detail_lost: k.detail_lost,
                  detail_bad: k.detail_bad, detail_gap: k.detail_gap },
      /* F3: filtro de movimento da estatística (as leituras vêm todas) */
      filter: a.filter ? { motion_min: a.filter.min, motion_max: a.filter.max } : null,
      warnings: a.warnings,
      axes: {}
    };
    const axisJson = (x) => {
      const s = x.stats;
      return {
        label: x.label,
        samples: s ? s.n : 0,
        samples_all: x.all.length,
        cut: x.cut,
        unit: "ns",
        stats: s ? {
          n: s.n, min: s.min, p50: s.p50, mean: Math.round(s.mean), p95: s.p95, p99: s.p99,
          max: s.max, std: Number(s.std.toFixed(1)), first: s.first, last: s.last
        } : null,
        display: s ? {
          min: latency(s.min), p50: latency(s.p50), mean: latency(s.mean), p95: latency(s.p95),
          p99: latency(s.p99), max: latency(s.max), std: latency(s.std)
        } : null,
        readings: x.all.map((r) => (r.dx === undefined || r.dx === null
          ? { seq: r.seq, latency_ns: r.lat }
          : { seq: r.seq, latency_ns: r.lat, dx: r.dx, dy: r.dy, buttons: r.btn, ...(r.guess ? { guessed: true } : {}) }))
      };
    };
    if (a.hold) {
      /* F4: axes.hold com as 4 métricas e uma leitura por pressionamento */
      const metrics = {};
      for (const x of a.axes) { const j = axisJson(x); delete j.readings; delete j.samples_all; delete j.cut; metrics[x.key] = j; }
      obj.axes.hold = {
        label: label("cfg.mode.h"),
        samples: a.holdRows.length,
        cut: a.axes[0].cut,
        metrics,
        readings: a.holdRows.map((r) => ({ seq: r.seq, hold_t1_ns: r.holdT1, hold_t0_ns: r.holdT0,
                                           press_ns: r.press, release_ns: r.release, flags: r.flags || 0 }))
      };
    } else {
      for (const x of a.axes) obj.axes[x.key] = axisJson(x);
    }
    return JSON.stringify(obj, null, 2) + "\n";
  }

  /* ============================ build ============================ */
  function build(ctx) {
    const a = analyze(ctx || {});
    return {
      txt: txtBuild(a), md: mdBuild(a), csv: csvBuild(a), json: jsonBuild(a),
      ext: EXT, mime: MIME,
      axes: a.axes.map((x) => ({ key: x.key, label: x.label, unit: x.unit, stats: x.stats }))
    };
  }

  return { build, label, META, META_KEYS, metaClean, inFilter, filterOn, num, numRaw, latency, unitOf, raw, statsOf, histogram, quantile, stamp, clock, ext: EXT, mime: MIME };
})();

if (typeof module === "object" && module.exports) module.exports = Report;
