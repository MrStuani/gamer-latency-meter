/*
 * medidor — duracao do pressionamento (F4). Ver hold.h.
 */
#include <string.h>
#include "hold.h"

/* a vem antes de b (volta de 32 bits) */
static bool before(uint32_t a, uint32_t b) { return (int32_t)(a - b) < 0; }

static uint32_t us_ticks(uint32_t us, uint32_t hz) { return (uint32_t)((uint64_t)us * hz / 2000000ull); }

void hold_config(hold_t *h, const cfg_t *c, uint32_t hz) {
    h->hz = hz;
    h->holdoff_ticks   = us_ticks(c->holdoff_us, hz);
    h->rest_ticks      = us_ticks(c->rest_us, hz);
    h->quiet_ticks     = us_ticks(c->quiet_us, hz);
    h->timeout_us      = c->timeout_us;
    h->hold_timeout_us = c->hold_timeout_us;
}

void hold_restart(hold_t *h) {
    memset(h->qh, 0, sizeof h->qh);
    memset(h->qn, 0, sizeof h->qn);
    h->t1_high = h->have_t0_edge = h->have_t1_rise = h->have_press = h->have_release = false;
    h->pend = false;
}

void hold_stop(hold_t *h) { h->pend = false; }

void hold_clear_stats(hold_t *h) {
    h->seq = h->ok = h->to = h->drop = h->order = h->stray = h->bounce = h->qovf = 0;
}

void hold_edge(hold_t *h, int ev, uint32_t t, uint32_t now_us) {
    if (ev < 0 || ev > 3) return;
    if (h->qn[ev] == HOLD_Q) { h->qovf++; return; }
    uint8_t i = (uint8_t)((h->qh[ev] + h->qn[ev]) % HOLD_Q);
    h->q[ev][i].t = t;
    h->q[ev][i].us = now_us;
    h->qn[ev]++;
}

static uint32_t ns(uint32_t dt, uint32_t hz) { return ticks_to_ns(dt, hz); }

static void emit(hold_t *h, uint8_t type) {
    hold_ev_t e;
    memset(&e, 0, sizeof e);
    e.type = type;
    e.seq  = h->pend_seq;
    e.t0p  = h->a;
    if (h->has_t0r) { e.t0r = h->t0r; e.hold_t0_ns = ns(h->t0r - h->a, h->hz); }
    if (h->has_t1r) { e.t1r = h->t1r; e.press_ns = ns(h->t1r - h->a, h->hz); }
    if (h->has_t1f) { e.t1f = h->t1f; e.hold_t1_ns = ns(h->t1f - h->t1r, h->hz); }
    if (h->has_t0r && h->has_t1f) {
        if (before(h->t1f, h->t0r)) {
            uint32_t d = ns(h->t0r - h->t1f, h->hz);
            e.release_ns = d > 0x7FFFFFFFu ? INT32_MIN : -(int32_t)d;
            e.flags |= HOLD_F_RELEASE_NEG;
        } else {
            uint32_t d = ns(h->t1f - h->t0r, h->hz);
            e.release_ns = d > 0x7FFFFFFFu ? INT32_MAX : (int32_t)d;
        }
    }
    h->pend = false;
    h->emit(&e);
}

static void on_t0_press(hold_t *h, uint32_t t, uint32_t us) {
    bool     had_edge  = h->have_t0_edge;
    uint32_t prev_edge = h->last_t0_edge;
    h->have_t0_edge = true;
    h->last_t0_edge = t;
    h->t0_edge_us = us;

    if (h->pend && !h->has_t0r) { h->bounce++; return; }                     /* reaperto com o T0 ainda apertado */
    if (h->have_press && (uint32_t)(t - h->last_press) < h->holdoff_ticks) { h->bounce++; return; }
    if (h->have_release && (uint32_t)(t - h->last_release) < h->holdoff_ticks) { h->bounce++; return; }
    if (had_edge && (uint32_t)(t - prev_edge) < h->rest_ticks) { h->bounce++; return; }   /* repouso curto */

    if (h->pend) { h->drop++; emit(h, FT_DROPPED); }                         /* T1 do anterior nao desceu */

    h->last_press = t;
    h->press_us = us;
    h->have_press = true;
    if (h->t1_high || (h->have_t1_rise && (uint32_t)(t - h->last_t1_rise) < h->quiet_ticks)) {
        /* T1 ja alto ou recem-subido: nao e deste aperto */
        hold_ev_t e;
        memset(&e, 0, sizeof e);
        e.type = FT_ORDER; e.seq = ++h->seq; e.t0p = t; e.t1r = h->last_t1_rise;
        h->order++;
        h->emit(&e);
        return;
    }
    h->pend = true;
    h->pend_seq = ++h->seq;
    h->a = t;
    h->a_us = us;
    h->has_t1r = h->has_t1f = h->has_t0r = false;
}

static void on_t0_release(hold_t *h, uint32_t t, uint32_t us) {
    h->have_t0_edge = true;
    h->last_t0_edge = t;
    h->t0_edge_us = us;
    if (!h->pend || h->has_t0r) return;
    if ((uint32_t)(t - h->a) < h->holdoff_ticks) { h->bounce++; return; }   /* bounce do aperto */
    h->t0r = t;
    h->has_t0r = true;
    h->last_release = t;
    h->release_us = us;
    h->have_release = true;
}

static void on_t1_rise(hold_t *h, uint32_t t, uint32_t us) {
    h->t1_high = true;
    h->have_t1_rise = true;
    h->last_t1_rise = t;
    h->t1_rise_us = us;
    if (h->pend && !h->has_t1r) { h->t1r = t; h->has_t1r = true; }
    else if (!h->pend) h->stray++;
}

static void on_t1_fall(hold_t *h, uint32_t t) {
    h->t1_high = false;
    if (h->pend && h->has_t1r && !h->has_t1f) { h->t1f = t; h->has_t1f = true; }
}

/* O contador do PIO da a volta a cada ~57 s (150 MHz): bordas velhas deixam de
   valer para holdoff, repouso e silencio, como no pair_poll. */
static void hold_forget(hold_t *h, uint32_t now_us) {
    if (h->have_t0_edge && (uint32_t)(now_us - h->t0_edge_us) > PAIR_FORGET_US) h->have_t0_edge = false;
    if (h->have_t1_rise && (uint32_t)(now_us - h->t1_rise_us) > PAIR_FORGET_US) h->have_t1_rise = false;
    if (h->have_press   && (uint32_t)(now_us - h->press_us)   > PAIR_FORGET_US) h->have_press = false;
    if (h->have_release && (uint32_t)(now_us - h->release_us) > PAIR_FORGET_US) h->have_release = false;
}

void hold_poll(hold_t *h, uint32_t now_us) {
    hold_forget(h, now_us);
    for (;;) {
        /* menor timestamp entre as cabecas das filas */
        int best = -1;
        for (int k = 0; k < 4; k++) {
            if (!h->qn[k]) continue;
            if (best < 0 || before(h->q[k][h->qh[k]].t, h->q[best][h->qh[best]].t)) best = k;
        }
        if (best < 0) break;
        uint32_t t = h->q[best][h->qh[best]].t, us = h->q[best][h->qh[best]].us;
        if ((uint32_t)(now_us - us) <= HOLD_MARGIN_US) break;   /* algum anterior pode nao ter sido lido */
        h->qh[best] = (uint8_t)((h->qh[best] + 1) % HOLD_Q);
        h->qn[best]--;

        switch (best) {
        case HEV_T0_PRESS:   on_t0_press(h, t, us); break;
        case HEV_T0_RELEASE: on_t0_release(h, t, us); break;
        case HEV_T1_RISE:    on_t1_rise(h, t, us); break;
        case HEV_T1_FALL:    on_t1_fall(h, t);      break;
        }
        if (h->pend && h->has_t1r && h->has_t1f && h->has_t0r) { h->ok++; emit(h, FT_SAMPLE); }
    }

    if (h->pend) {
        uint32_t age = now_us - h->a_us;
        if ((!h->has_t1r && age > h->timeout_us) || age > h->hold_timeout_us) { h->to++; emit(h, FT_TIMEOUT); }
    }
}

static void put32(uint8_t *p, uint32_t v) { memcpy(p, &v, 4); }   /* little-endian nos dois chips */

void hold_frame(uint8_t out[HOLD_FRAME_LEN], uint8_t sess, const hold_ev_t *e) {
    out[0] = e->type;
    out[1] = HOLD_MODE;
    out[2] = e->flags;
    out[3] = sess;
    put32(out + 4,  e->seq);
    put32(out + 8,  e->t0p);
    put32(out + 12, e->t0r);
    put32(out + 16, e->t1r);
    put32(out + 20, e->t1f);
    put32(out + 24, e->hold_t1_ns);
    put32(out + 28, e->hold_t0_ns);
    put32(out + 32, e->press_ns);
    put32(out + 36, (uint32_t)e->release_ns);
}
