/*
 * medidor-rp2350 — pareamento T0 -> T1 e parser do CONF.
 *
 * Codigo puro, sem pico-sdk: o main.c chama estas funcoes no core 1 (e no
 * core 0, para o CONF) e os testes (tests/measure.test.c) compilam no PC.
 * Timestamps t em contagens crescentes do PIO (1 contagem = 2 ciclos de clk_sys);
 * now_us em microssegundos (time_us_32()).
 */
#ifndef MEASURE_H
#define MEASURE_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

enum { PULL_FLOAT, PULL_UP, PULL_DOWN };
enum { FT_SAMPLE = 0, FT_TIMEOUT = 1, FT_ORDER = 2, FT_DROPPED = 3 };

typedef struct {
    uint8_t  t0pull;
    bool     t0_rising;
    uint8_t  mode;             /* 0 = click, 1 = motion, 2 = duracao (hold.h) */
    uint32_t holdoff_us;
    uint32_t timeout_us;
    uint32_t rest_us;          /* T0 em repouso por rest_us antes de rearmar (0 = desliga) */
    uint32_t quiet_us;         /* nenhum T1 do eixo por quiet_us antes do T0 (0 = desliga) */
    uint32_t hold_timeout_us;  /* modo h: pressionamento inteiro dentro disto */
} cfg_t;

/* holdoff de 200 ms: o mesmo dos presets do app. O app espelha esta linha em
   FW_DEFAULT (app.js) e o teste tests/app.smoke.mjs confere os dois. */
#define CFG_REST_DEFAULT_US   5000u
#define CFG_QUIET_DEFAULT_US  5000u
#define CFG_HOLD_TIMEOUT_DEFAULT_US 2000000u
#define CFG_DEFAULT_INIT { PULL_FLOAT, true, 0, 200000, 100000, 5000, 5000, 2000000 }

/* Depois disto uma borda deixa de valer para holdoff e silencio. Maior que os
   dois maximos do CONF (1 s) e bem menor que a volta do contador do PIO. */
#define PAIR_FORGET_US       10000000u
#define CONF_HOLDOFF_MAX_US  1000000u
#define CONF_TIMEOUT_MIN_US  100u
#define CONF_TIMEOUT_MAX_US  4000000u     /* lat_ns e u32: satura em 4,29 s */
#define CONF_REST_MAX_US     1000000u
#define CONF_QUIET_MAX_US    1000000u
#define CONF_HOLD_MIN_US     10000u
#define CONF_HOLD_MAX_US     4000000u     /* hold_t1_ns e u32: satura em 4,29 s */

enum { CONF_OK = 0, CONF_ERR_SYNTAX, CONF_ERR_PULL, CONF_ERR_RANGE };

/* args = o que vem depois de "CONF ":
     <pull> <edge> <mode> <holdoff_us> <timeout_us> [<rest_us> <quiet_us> [<hold_timeout_us>]]
   mode = c | m | h. Sem os opcionais, ficam no padrao. Devolve CONF_OK e preenche *out. */
int  conf_parse(const char *args, cfg_t *out);
/* Eco do #ACK CONF, sempre com os 8 campos: "f r c 200000 100000 5000 5000 2000000". */
void conf_echo(char *buf, size_t n, const cfg_t *c);

typedef void (*frame_fn)(uint8_t type, uint32_t seq, uint32_t t0, uint32_t t1, uint32_t lat_ns);

typedef struct {
    frame_fn emit;
    uint32_t hz, holdoff_ticks, timeout_us, rest_us, quiet_ticks;
    bool     pend, have_last, have_t1;
    uint32_t pend_t0, pend_seq, pend_us, last_t0, last_t1;
    bool     rest_token, rest_valid;   /* repouso: token = T0 pode rearmar */
    uint32_t rest_start;
    uint32_t now_us, last_t0_us, last_t1_us;   /* para esquecer bordas velhas */
    /* lidos pelo core 0 no STAT */
    volatile uint32_t seq, ok, to, drop, order, stray, bounce;
} pair_t;

uint32_t ticks_to_ns(uint32_t dt, uint32_t hz);

void pair_config(pair_t *p, const cfg_t *c, uint32_t hz_sys);
void pair_restart(pair_t *p);       /* SMs rearmadas: esquece o pendente e o ultimo T0 */
void pair_stop(pair_t *p);          /* descarta o pendente */
void pair_clear_stats(pair_t *p);

/* Numero de sessao gravado no f[3] de cada frame. Vai de 1 a 255 e pula o 0,
   que e o valor do firmware v2.0.x e, para o app, "frame sem numero". */
uint8_t session_next(uint8_t s);

/* Fila de comandos core 0 -> core 1 (um produtor, um consumidor). Os
   comandos rodam na ordem em que chegaram, e cada um leva a sua config
   (CONF) e o seu numero de sessao (START): um segundo CONF nao sobrescreve
   o primeiro durante a copia. Cabem CMDQ_N - 1. */
enum { CMD_CONF = 1, CMD_START = 2, CMD_STOP = 3, CMD_RESET = 4, CMD_SELFTEST = 5 };
#define CMDQ_N 8u               /* potencia de 2 */
typedef struct {
    uint8_t  op, sess;
    cfg_t    cfg;               /* CONF */
    uint32_t n, delay_us;       /* SELFTEST (selftest.h) */
} cmd_t;
typedef struct { cmd_t q[CMDQ_N]; uint32_t head, tail; } cmdq_t;   /* head: core 0; tail: core 1 */
void cmdq_init(cmdq_t *q);
bool cmdq_push(cmdq_t *q, const cmd_t *c);   /* core 0; false = cheia */
bool cmdq_pop(cmdq_t *q, cmd_t *out);        /* core 1; false = vazia */
void pair_t0(pair_t *p, uint32_t t, uint32_t now_us);
void pair_t1(pair_t *p, uint32_t t);
/* Chamar a cada volta do core 1, DEPOIS de drenar os FIFOs, com o nivel atual
   do pino T0 (t0_active = esta no nivel da acao). */
void pair_poll(pair_t *p, uint32_t now_us, bool t0_active);

#endif
