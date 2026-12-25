/*
 * medidor — autoteste (F1). Ver selftest.h.
 */
#include <stdio.h>
#include <string.h>
#include "selftest.h"

/* Numero decimal sem sinal; avanca *s. false se nao houver digito ou estourar. */
static bool parse_u32(const char **s, uint32_t *out) {
    const char *p = *s;
    uint64_t v = 0;
    if (*p < '0' || *p > '9') return false;
    while (*p >= '0' && *p <= '9') {
        v = v * 10u + (uint64_t)(*p - '0');
        if (v > 0xFFFFFFFFull) return false;
        p++;
    }
    *out = (uint32_t)v;
    *s = p;
    return true;
}

int selftest_parse(const char *args, uint32_t *n, uint32_t *delay_us) {
    const char *p = args;
    uint32_t a, b;
    while (*p == ' ') p++;
    if (!parse_u32(&p, &a) || *p != ' ') return ST_PARSE_SYNTAX;
    while (*p == ' ') p++;
    if (!parse_u32(&p, &b)) return ST_PARSE_SYNTAX;
    while (*p == ' ') p++;
    if (*p) return ST_PARSE_SYNTAX;
    if (a < 1 || a > ST_N_MAX || b < ST_DELAY_MIN_US || b > ST_DELAY_MAX_US) return ST_PARSE_RANGE;
    *n = a;
    *delay_us = b;
    return ST_PARSE_OK;
}

uint32_t selftest_cycles(uint32_t delay_us, uint32_t hz) {
    /* arredonda para o par mais proximo */
    uint64_t c = ((uint64_t)delay_us * hz + 1000000ull) / 2000000ull * 2ull;
    return c < 4 ? 4u : (uint32_t)c;
}

/* set pins,1 no ciclo 0; "jmp x--" com X = N roda N+1 vezes (ciclos 1..N+1);
   set pins,3 no ciclo N+2. */
uint32_t selftest_pio_count(uint32_t cycles) { return cycles - 2u; }

uint32_t selftest_period_us(uint32_t delay_us) { return delay_us + ST_HOLD_US + ST_GAP_US; }

void selftest_cfg(uint32_t delay_us, cfg_t *c) {
    c->t0pull     = PULL_FLOAT;
    c->t0_rising  = true;
    c->mode       = 0;
    c->holdoff_us = delay_us + ST_HOLD_US + ST_GAP_US / 2u;   /* entre o fim do par e o proximo */
    c->timeout_us = delay_us + 1000u;
    c->rest_us    = 1000u;
    c->quiet_us   = 1000u;
    c->hold_timeout_us = CFG_HOLD_TIMEOUT_DEFAULT_US;
}

void st_acc_init(st_acc_t *a, uint32_t n, uint32_t cycles) {
    memset(a, 0, sizeof *a);
    a->req = n;
    a->exp_ticks = cycles / 2u;
    a->min = 0xFFFFFFFFu;
}

void st_acc_frame(st_acc_t *a, uint8_t type, uint32_t t0, uint32_t t1) {
    switch (type) {
    case FT_SAMPLE: {
        uint32_t dt = t1 - t0;                          /* mod 2^32: atravessa a volta */
        a->samples++;
        if (dt < a->min) a->min = dt;
        if (dt > a->max) a->max = dt;
        uint32_t dev = dt > a->exp_ticks ? dt - a->exp_ticks : a->exp_ticks - dt;
        if (dev > 1u) { if (!a->bad) a->first_bad = dt; a->bad++; }
        break;
    }
    case FT_TIMEOUT: a->timeouts++; break;
    case FT_ORDER:   a->order++;    break;
    case FT_DROPPED: a->dropped++;  break;
    }
}

int st_verdict(const st_acc_t *a, uint32_t stray, bool aborted) {
    if (aborted)                         return ST_ABORTED;
    if (!a->samples && !a->timeouts)     return ST_NO_T0;    /* nenhum T0 chegou */
    if (!a->samples)                     return ST_NO_T1;    /* T0 sim, T1 nunca */
    if (a->bad)                          return ST_DEVIATION;
    if (a->samples != a->req || a->timeouts || a->order || a->dropped || stray) return ST_LOSS;
    return ST_PASS;
}

size_t st_report(const st_acc_t *a, uint32_t stray, bool aborted, uint32_t hz, char *buf, size_t n) {
    static const char *const why[] = { "", "sem_t0", "sem_t1", "desvio", "perdas", "interrompido" };
    int v = st_verdict(a, stray, aborted);
    int k = v == ST_PASS ? snprintf(buf, n, "#SELFTEST ok ")
                         : snprintf(buf, n, "#SELFTEST falhou motivo=%s ", why[v]);
    if (k < 0 || (size_t)k >= n) return k < 0 ? 0 : n - 1;
    int m = snprintf(buf + k, n - (size_t)k,
        "n=%lu/%lu esperado_ns=%lu min_ns=%lu max_ns=%lu fora=%lu primeiro_ns=%lu "
        "timeouts=%lu order=%lu dropped=%lu stray=%lu",
        (unsigned long)a->samples, (unsigned long)a->req,
        (unsigned long)ticks_to_ns(a->exp_ticks, hz),
        (unsigned long)(a->samples ? ticks_to_ns(a->min, hz) : 0),
        (unsigned long)(a->samples ? ticks_to_ns(a->max, hz) : 0),
        (unsigned long)a->bad,
        (unsigned long)(a->bad ? ticks_to_ns(a->first_bad, hz) : 0),
        (unsigned long)a->timeouts, (unsigned long)a->order, (unsigned long)a->dropped,
        (unsigned long)stray);
    if (m < 0) return (size_t)k;
    size_t len = (size_t)k + (size_t)m;
    return len >= n ? n - 1 : len;
}
