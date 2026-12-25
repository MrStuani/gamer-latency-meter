/*
 * medidor — duracao do pressionamento (F4, modo h).
 *
 * Quatro bordas, cada uma numa SM do PIO0 com a mesma base de tempo:
 *   T0 press (borda de acao do T0), T0 release (a outra), T1 rise, T1 fall
 *   (T1_CLICK). PA0 do CH32 e um nivel: alto enquanto o botao do mouse ou
 *   alguma tecla esta apertada, entao o T1 tem as duas bordas.
 *
 *   hold_t1 = t1_fall - t1_rise     (duracao reportada: o dado principal)
 *   hold_t0 = t0_release - t0_press (duracao fisica)
 *   press   = t1_rise - t0_press    (latencia de aperto)
 *   release = t1_fall - t0_release  (latencia de soltura; pode ser negativa)
 *
 * As quatro filas chegam separadas. Um evento so e processado quando ja passou
 * HOLD_MARGIN_US desde que foi lido do FIFO: ai todo evento anterior a ele, de
 * qualquer fila, ja foi lido, e o menor timestamp entre as cabecas das filas e
 * mesmo o proximo. Os timestamps sao contagens crescentes do PIO (1 contagem =
 * 2 ciclos), comparados com volta de 32 bits.
 *
 * Codigo puro, sem pico-sdk (testado em tests/hold.test.c).
 */
#ifndef HOLD_H
#define HOLD_H

#include <stdbool.h>
#include <stdint.h>
#include "measure.h"

#define HOLD_FRAME_LEN   40
#define HOLD_MODE        2         /* byte 1 do frame e cfg.mode */
#define HOLD_MARGIN_US   100u
#define HOLD_Q           16u
#define HOLD_F_RELEASE_NEG 0x01    /* T1 caiu antes do T0 soltar */

enum { HEV_T0_PRESS = 0, HEV_T0_RELEASE = 1, HEV_T1_RISE = 2, HEV_T1_FALL = 3 };

typedef struct {
    uint8_t  type, flags;          /* FT_* */
    uint32_t seq;
    uint32_t t0p, t0r, t1r, t1f;   /* 0 = nao chegou */
    uint32_t hold_t1_ns, hold_t0_ns, press_ns;
    int32_t  release_ns;
} hold_ev_t;

typedef void (*hold_fn)(const hold_ev_t *e);

typedef struct {
    hold_fn  emit;
    uint32_t hz, holdoff_ticks, rest_ticks, quiet_ticks, timeout_us, hold_timeout_us;
    struct { uint32_t t, us; } q[4][HOLD_Q];
    uint8_t  qh[4], qn[4];
    /* niveis e ultimas bordas */
    bool     t1_high, have_t0_edge, have_t1_rise, have_press, have_release;
    uint32_t last_t0_edge, last_t1_rise, last_press, last_release;
    uint32_t t0_edge_us, t1_rise_us, press_us, release_us;   /* quando foram lidas (hold_forget) */
    /* pressionamento pendente */
    bool     pend, has_t1r, has_t1f, has_t0r;
    uint32_t pend_seq, a, a_us, t1r, t1f, t0r;
    /* lidos pelo core 0 no STAT */
    volatile uint32_t seq, ok, to, drop, order, stray, bounce, qovf;
} hold_t;

void hold_config(hold_t *h, const cfg_t *c, uint32_t hz);
void hold_restart(hold_t *h);              /* SMs rearmadas: esquece filas, pendente e niveis */
void hold_stop(hold_t *h);
void hold_clear_stats(hold_t *h);
/* Uma borda lida do FIFO: ev = HEV_*, t = contagem crescente, now_us = quando foi lida. */
void hold_edge(hold_t *h, int ev, uint32_t t, uint32_t now_us);
/* A cada volta do core 1, depois de ler os FIFOs. */
void hold_poll(hold_t *h, uint32_t now_us);
/* Payload do pacote PROTO_KIND_HOLD (docs/protocol.md). */
void hold_frame(uint8_t out[HOLD_FRAME_LEN], uint8_t sess, const hold_ev_t *e);

#endif
