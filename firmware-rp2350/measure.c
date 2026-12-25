/*
 * medidor-rp2350 — pareamento T0 -> T1 e parser do CONF (ver measure.h).
 */
#include <stdio.h>
#include <string.h>
#include "measure.h"

static const char *const PULL_NAME[] = { "f", "up", "down" };

int conf_parse(const char *args, cfg_t *out) {
    char pull[8], e, m;
    unsigned long ho, to, rest = CFG_REST_DEFAULT_US, quiet = CFG_QUIET_DEFAULT_US, hold = CFG_HOLD_TIMEOUT_DEFAULT_US;
    int n = sscanf(args, "%7s %c %c %lu %lu %lu %lu %lu", pull, &e, &m, &ho, &to, &rest, &quiet, &hold);
    if (n != 5 && n != 7 && n != 8) return CONF_ERR_SYNTAX;

    uint8_t p;
    if      (!strcmp(pull, "f"))    p = PULL_FLOAT;
    else if (!strcmp(pull, "up"))   p = PULL_UP;
    else if (!strcmp(pull, "down")) p = PULL_DOWN;
    else return CONF_ERR_PULL;

    if ((e != 'r' && e != 'f') || (m != 'c' && m != 'm' && m != 'h') || ho > CONF_HOLDOFF_MAX_US ||
        to < CONF_TIMEOUT_MIN_US || to > CONF_TIMEOUT_MAX_US ||
        rest > CONF_REST_MAX_US || quiet > CONF_QUIET_MAX_US ||
        hold < CONF_HOLD_MIN_US || hold > CONF_HOLD_MAX_US)
        return CONF_ERR_RANGE;

    *out = (cfg_t){ p, e == 'r', (uint8_t)(m == 'm' ? 1 : m == 'h' ? 2 : 0), (uint32_t)ho, (uint32_t)to,
                    (uint32_t)rest, (uint32_t)quiet, (uint32_t)hold };
    return CONF_OK;
}

void conf_echo(char *buf, size_t n, const cfg_t *c) {
    snprintf(buf, n, "%s %c %c %lu %lu %lu %lu %lu", PULL_NAME[c->t0pull], c->t0_rising ? 'r' : 'f',
             "cmh"[c->mode < 3 ? c->mode : 0], (unsigned long)c->holdoff_us, (unsigned long)c->timeout_us,
             (unsigned long)c->rest_us, (unsigned long)c->quiet_us, (unsigned long)c->hold_timeout_us);
}

uint32_t ticks_to_ns(uint32_t dt, uint32_t hz) {
    uint64_t ns = (uint64_t)dt * 2000000000ull / hz;          /* 1 contagem = 2 ciclos */
    return ns > 0xFFFFFFFFull ? 0xFFFFFFFFu : (uint32_t)ns;
}

void pair_config(pair_t *p, const cfg_t *c, uint32_t hz_sys) {
    p->hz = hz_sys;
    p->holdoff_ticks = (uint32_t)((uint64_t)c->holdoff_us * hz_sys / 2000000ull);
    p->timeout_us = c->timeout_us;
    p->rest_us = c->rest_us;
    p->quiet_ticks = (uint32_t)((uint64_t)c->quiet_us * hz_sys / 2000000ull);
}

void pair_restart(pair_t *p) {
    p->pend = false; p->have_last = false;
    p->have_t1 = false;                             /* contador do PIO recomeca */
    p->rest_token = false; p->rest_valid = false;   /* espera rest_us de repouso */
}
void pair_stop(pair_t *p)    { p->pend = false; }

void pair_clear_stats(pair_t *p) {
    p->seq = p->ok = p->to = p->drop = p->order = p->stray = p->bounce = 0;
}

/* head so o core 0 escreve, tail so o core 1. O store-release do indice
   publica o conteudo do slot; o load-acquire do outro lado o enxerga. */
void cmdq_init(cmdq_t *q) { q->head = q->tail = 0; }

bool cmdq_push(cmdq_t *q, const cmd_t *c) {
    uint32_t h = q->head, t = __atomic_load_n(&q->tail, __ATOMIC_ACQUIRE);
    if (h - t >= CMDQ_N - 1u) return false;
    q->q[h & (CMDQ_N - 1u)] = *c;
    __atomic_store_n(&q->head, h + 1u, __ATOMIC_RELEASE);
    return true;
}

bool cmdq_pop(cmdq_t *q, cmd_t *out) {
    uint32_t t = q->tail, h = __atomic_load_n(&q->head, __ATOMIC_ACQUIRE);
    if (h == t) return false;
    *out = q->q[t & (CMDQ_N - 1u)];
    __atomic_store_n(&q->tail, t + 1u, __ATOMIC_RELEASE);
    return true;
}

uint8_t session_next(uint8_t s) { return s == 255 ? 1 : (uint8_t)(s + 1); }

/* Repouso: o PIO so entrega bordas ativas, entao o core 1 le o nivel do pino
   a cada volta (pair_poll). O token e concedido depois de rest_us seguidos em
   repouso e consumido pelo T0 aceito. Toda borda ativa reinicia a contagem,
   mesmo um pulso curto que a leitura do pino nao chegou a ver. Ler o nivel
   ativo nao tira o token: a borda que o causou pode ainda estar no FIFO. */
void pair_t0(pair_t *p, uint32_t t, uint32_t now_us) {
    if (p->rest_us) { p->rest_start = now_us; p->rest_valid = true; }
    if (p->have_last && (uint32_t)(t - p->last_t0) < p->holdoff_ticks) return;   /* debounce */
    if (p->rest_us) {
        if (!p->rest_token) { p->bounce++; return; }                    /* nao voltou ao repouso */
        p->rest_token = false;
    }
    p->last_t0 = t; p->have_last = true; p->last_t0_us = now_us;
    /* Silencio: um T1 do eixo ha menos de quiet_us. Em movimento continuo o T1
       que viria depois seria de um movimento anterior. O T0 nao fica pendente
       e sai como ORDER: um T1 veio antes dele. */
    if (p->quiet_ticks && p->have_t1 && (uint32_t)(t - p->last_t1) < p->quiet_ticks) {
        p->emit(FT_ORDER, ++p->seq, t, p->last_t1, 0); p->order++; return;
    }
    if (p->pend) { p->emit(FT_DROPPED, p->pend_seq, p->pend_t0, 0, 0); p->drop++; }
    p->pend = true; p->pend_t0 = t; p->pend_seq = ++p->seq; p->pend_us = now_us;
}

void pair_t1(pair_t *p, uint32_t t) {
    p->last_t1 = t; p->have_t1 = true; p->last_t1_us = p->now_us;
    if (!p->pend) { p->stray++; return; }
    uint32_t dt = t - p->pend_t0;
    p->pend = false;
    /* T1 antes de T0: o core 1 drena o T0 primeiro, entao um T1 anterior lido
       na mesma volta chega aqui (com quiet_us, os de voltas anteriores param no pair_t0). */
    if (dt >= 0x80000000u) {
        p->emit(FT_ORDER, p->pend_seq, p->pend_t0, t, 0); p->order++; return;
    }
    p->emit(FT_SAMPLE, p->pend_seq, p->pend_t0, t, ticks_to_ns(dt, p->hz));
    p->ok++;
}

/* O contador do PIO da a volta a cada ~57 s (150 MHz). Sem esquecer as bordas
   velhas, um T0 que caisse uma volta inteira depois do anterior pareceria estar
   dentro do holdoff (ou do silencio) e sumiria. */
void pair_poll(pair_t *p, uint32_t now_us, bool t0_active) {
    p->now_us = now_us;
    if (p->have_last && (uint32_t)(now_us - p->last_t0_us) > PAIR_FORGET_US) p->have_last = false;
    if (p->have_t1   && (uint32_t)(now_us - p->last_t1_us) > PAIR_FORGET_US) p->have_t1 = false;
    if (p->rest_us) {
        if (t0_active)          p->rest_valid = false;
        else if (!p->rest_valid) { p->rest_valid = true; p->rest_start = now_us; }
        else if ((uint32_t)(now_us - p->rest_start) >= p->rest_us) p->rest_token = true;
    }
    if (p->pend && (uint32_t)(now_us - p->pend_us) > p->timeout_us) {
        p->emit(FT_TIMEOUT, p->pend_seq, p->pend_t0, 0, 0);
        p->to++; p->pend = false;
    }
}
