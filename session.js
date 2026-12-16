/* Medidor de Latência — estado da medição: amostras, contadores, duração e
   configuração confirmada pelo dispositivo. Script clássico (sem módulos ES). */

"use strict";

/* ============================ estado global ============================ */
const MAX_SAMPLES = 4000;          // amostras mantidas por modo
const DATA = { click: [], motion: [] };   // {seq, t0, t1, lat}

let running = false;
let startedAt = 0;
let elapsedFinal = 0;      // duração congelada no STOP/RESET/desconexão
/* lost = frames que não chegaram (buraco no seq); corrupt = pacotes descartados no parser */
const emptyCounters = () => ({ total: 0, timeouts: 0, drops: 0, lost: 0, corrupt: 0 });
let stCounters = emptyCounters();
let lastSeq = 0;           // último seq recebido (0 = nenhum desde o START/limpar)
let devInfo = { ver: null, hz: null, order: 0, stray: 0 };
let deviceCfg = null;      // última configuração confirmada pelo dispositivo (eco do #ACK CONF)
let sessionCfg = null;     // configuração confirmada da medição atual/última — vai para o relatório
let unsaved = false;       // há amostras recebidas desde a última exportação

/* ============================ estatísticas ============================ */
/* Duração: ao vivo durante a medição; depois dela, o valor congelado no fim. */
const elapsedNow = () => (running && startedAt ? Date.now() - startedAt : elapsedFinal);

function stopClock() {
  if (running && startedAt) elapsedFinal = Date.now() - startedAt;
  running = false;
}

/* Configuração no formato de readConfig(), a partir dos valores do firmware.
   rest/quiet null = firmware antigo, que não informa esses campos. */
function cfgOf(t0pull, edge, mode, holdoff_us, timeout_us, rest_us = null, quiet_us = null) {
  const ms = (us) => (us === null ? null : us / 1000);
  return { t0pull, edge, mode, holdoff_ms: holdoff_us / 1000, holdoff_us, timeout_us,
           rest_ms: ms(rest_us), rest_us, quiet_ms: ms(quiet_us), quiet_us };
}

/* "#ACK CONF up f c 200000 100000 5000 5000" -> configuração confirmada.
   O firmware até a v1.0.1 ecoa só os 5 primeiros campos. */
function parseAckConf(t) {
  const m = /^#ACK CONF (\S+) ([rf]) ([cm]) (\d+) (\d+)(?: (\d+) (\d+))?/.exec(t);
  if (!m) return null;
  const opt = (v) => (v === undefined ? null : Number(v));
  return cfgOf(m[1], m[2], m[3], Number(m[4]), Number(m[5]), opt(m[6]), opt(m[7]));
}

function clearData() {
  DATA.click.length = 0; DATA.motion.length = 0;
  stCounters = emptyCounters();
  lastSeq = 0;
  devInfo.order = 0; devInfo.stray = 0;
  unsaved = false;
}

/* Espelho do CFG_DEFAULT de firmware-rp2350/main.c: é o que o dispositivo usa
   depois do RESET. tests/app.smoke.mjs confere que os dois não divergem. */
const FW_DEFAULT = cfgOf("f", "r", "c", 200000, 100000, 5000, 5000);

function reportContext() {
  return {
    data: DATA,
    counters: stCounters,
    config: sessionCfg || readConfig(),
    dev: devInfo,
    elapsedMs: elapsedNow()
  };
}
