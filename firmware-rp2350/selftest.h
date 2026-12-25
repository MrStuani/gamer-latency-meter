/*
 * medidor — autoteste (F1): o Pico gera pares T0 -> T1 com atraso conhecido
 * e mede os proprios pulsos pelo caminho normal (PIO0 -> pareamento).
 *
 * Ligacao: GP6 -> GP2 (T0) e GP7 -> GP3 (T1_CLICK), cada jumper com 1 kOhm.
 * O gerador (PIO1) sobe GP6, espera um numero exato de ciclos e sobe GP7.
 *
 * Codigo puro, sem pico-sdk (testado em tests/selftest.test.c): parser do
 * comando, configuracao propria do teste, contas de ciclos e o veredito.
 */
#ifndef SELFTEST_H
#define SELFTEST_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include "measure.h"

#define ST_PIN_A          6       /* -> GP2 (T0) */
#define ST_PIN_B          7       /* -> GP3 (T1_CLICK) */

#define ST_N_MAX          2000u
#define ST_DELAY_MIN_US   1u
#define ST_DELAY_MAX_US   10000u
#define ST_HOLD_US        1000u   /* os dois pinos ficam altos por atraso + isto */
#define ST_GAP_US         4000u   /* pinos baixos entre pares: > holdoff, repouso e silencio */
#define ST_SETTLE_US      5000u   /* antes do primeiro par */

enum { ST_PARSE_OK = 0, ST_PARSE_SYNTAX, ST_PARSE_RANGE };
enum { ST_PASS = 0, ST_NO_T0, ST_NO_T1, ST_DEVIATION, ST_LOSS, ST_ABORTED };

/* args = o que vem depois de "SELFTEST ": "<n> <atraso_us>". */
int      selftest_parse(const char *args, uint32_t *n, uint32_t *delay_us);

/* Atraso em ciclos de clk_sys, arredondado para par (o contador anda 1 a cada
   2 ciclos), no minimo 4. */
uint32_t selftest_cycles(uint32_t delay_us, uint32_t hz);
/* Valor que o gerador puxa do FIFO: o laco "jmp x--" roda X+1 vezes e o
   segundo "set" sai 2 ciclos depois do primeiro mais isso. */
uint32_t selftest_pio_count(uint32_t cycles);
uint32_t selftest_period_us(uint32_t delay_us);

/* Configuracao do teste: T0 na subida, clique, holdoff/timeout/repouso/silencio
   compativeis com o periodo acima. A do usuario volta no fim. */
void     selftest_cfg(uint32_t delay_us, cfg_t *c);

typedef struct {
    uint32_t req, exp_ticks;
    uint32_t samples, timeouts, order, dropped;
    uint32_t bad, first_bad;            /* fora de +-1 contagem (2 ciclos) */
    uint32_t min, max;                  /* contagens */
} st_acc_t;

void st_acc_init(st_acc_t *a, uint32_t n, uint32_t cycles);
/* Um frame do pareamento (FT_*), com t0/t1 em contagens crescentes. */
void st_acc_frame(st_acc_t *a, uint8_t type, uint32_t t0, uint32_t t1);
int  st_verdict(const st_acc_t *a, uint32_t stray, bool aborted);
/* "#SELFTEST ok n=... " ou "#SELFTEST falhou motivo=... ", sempre com os mesmos campos. */
size_t st_report(const st_acc_t *a, uint32_t stray, bool aborted, uint32_t hz, char *buf, size_t n);

#endif
