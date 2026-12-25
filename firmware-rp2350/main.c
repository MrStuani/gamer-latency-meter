/*
 * medidor-rp2350 v2.4.0
 * Firmware do medidor de latencia — fala com a pagina WebSerial (parser.js / serial.js).
 *
 * Pinos (troque nos #defines):
 *   GP2 = T0         (acao fisica: chave / fotodiodo + comparador)
 *   GP3 = T1_CLICK   (saida de clique do CH32V307)
 *   GP4 = T1_MOTION  (saida de movimento do CH32V307)
 *   GND comum com o CH32V307.
 *   GP5 = UART1 RX, 3 Mbps: detalhes do report vindos do PB10 do CH32 (detail.h).
 *         So conteudo (dx, dy, botoes); o instante continua sendo a borda T1.
 *   GP6 -> GP2 e GP7 -> GP3, cada um com 1 kOhm: so para o autoteste (SELFTEST,
 *         selftest.h). Fora do autoteste GP6/GP7 ficam como entrada.
 *
 * Arquitetura:
 *   PIO0: 3 SMs (uma por canal) iniciadas em sincronia, cada uma com contador
 *         decrescente livre -> timestamps na mesma base de tempo (ver edge_ts.pio).
 *   Core 0: USB CDC (stdio_usb), parser de comandos, envia frames binarios e linhas '#'.
 *           O pico-sdk exige iniciar o stdio_usb no core do alarm pool padrao (o 0),
 *           e as interrupcoes do USB ficam nesse core.
 *   Core 1: le os FIFOs, pareia T0->T1, detecta TIMEOUT / ORDER / DROPPED (measure.c),
 *           sem interrupcao do USB no caminho.
 *         No modo h (duracao, hold.h) sao 4 SMs: T0 aperto, T1 sobe, T1 desce
 *         (SM2, no GP3) e T0 solta (SM3), todas na mesma base de tempo.
 *   PIO1: 1 SM, gerador do autoteste (selftest.pio), parado fora do SELFTEST.
 *
 * Protocolo v2: toda mensagem para o host vai num pacote COBS + CRC16 terminado
 * em 0x00 (proto.c). Payload de um frame de medicao (20 bytes, little-endian):
 *   [0]=tipo (0 amostra, 1 timeout, 2 order, 3 dropped) [1]=modo (0 click, 1 motion)
 *   [2]=flags (0) [3]=0 [4..7]=seq [8..11]=t0 [12..15]=t1 [16..19]=lat (ns)
 *   t0/t1 em contagens crescentes (~Xpio), 1 contagem = 2 ciclos de PIO.
 * As respostas de texto ("#ACK ...", "#STAT ...") vao em pacotes de texto, sem '\n'.
 */

#include <stdio.h>
#include <stdarg.h>
#include <string.h>
#include "pico/stdlib.h"
#include "pico/multicore.h"
#include "pico/stdio_usb.h"
#include "pico/stdio/driver.h"
#include "hardware/pio.h"
#include "hardware/gpio.h"
#include "hardware/clocks.h"
#include "hardware/sync.h"
#include "hardware/uart.h"
#include "edge_ts.pio.h"
#include "selftest.pio.h"
#include "measure.h"
#include "proto.h"
#include "selftest.h"
#include "detail.h"
#include "hold.h"

/* O mesmo codigo roda no Pico 2 (RP2350, 150 MHz) e no Pico (RP2040,
   125 MHz); o #VER diz qual e. O app le o clock no #STAT (hz=). */
#if PICO_RP2040
#define FW_VERSION      "medidor-rp2040 v2.4.0"
#else
#define FW_VERSION      "medidor-rp2350 v2.4.0"
#endif

#define PIN_T0          2
#define PIN_T1_CLICK    3
#define PIN_T1_MOTION   4
#define T1_RISING       1      /* 1 = T1 marca na subida, 0 = na descida */

#define FRAME_LEN       PROTO_FRAME_LEN
#define RING_N          512    /* frames; potencia de 2 */
#define SLOT_LEN        40     /* maior payload do anel (frame de duracao) */

enum { SM_T0 = 0, SM_CLK = 1, SM_MOT = 2, SM_T0R = 3 };
#define SM_T1F SM_MOT                  /* modo h: a SM do movimento vira "T1 desce" no GP3 */

static const cfg_t CFG_DEFAULT = CFG_DEFAULT_INIT;

/* ---------------- estado (core 1 dono; core 0 so le stats) ---------------- */
static PIO  pio = pio0;
static uint off_rise, off_fall;

static cfg_t cfg = CFG_DEFAULT_INIT;
/* Comandos do core 0 para o core 1, na ordem de chegada (measure.h). */
static cmdq_t g_q;
static volatile bool     g_running;
/* Numero da sessao: decidido so pelo core 0, no START (sai no ACK e vai no
   comando), e copiado pelo core 1 quando executa o START. Cada frame leva o
   numero de quando foi criado; frames que ainda estavam no anel saem com o
   numero antigo. */
static volatile uint8_t  sess_cur;             /* core 1: vai no f[3]; o core 0 le no STAT */

static uint32_t hz_sys;
static pair_t   P;                             /* pareamento + contadores (measure.c) */

static volatile uint32_t st_fifo_full, st_ring_ovf;
/* Perda de borda de verdade: RXSTALL do FDEBUG. Com push noblock, o PIO marca a
   flag quando empurra para um FIFO cheio e o dado se perde (SDK 2.2.0,
   regs/pio.h do RP2350). Conta as voltas do core 1 em que isso aconteceu, T0 e
   T1 do eixo em teste separados. */
static volatile uint32_t st_stall_t0, st_stall_t1;

/* ---------------- autoteste (core 1 dono) ----------------
   Usa um pareamento e uma configuracao proprios (PS, ST.cfg): os contadores e
   a configuracao do usuario nao mudam, e nenhum frame vai para o anel. */
static PIO  gen = pio1;
static uint off_gen;
#define SM_GEN 0
static pair_t PS;
static struct {
    bool     on;
    cfg_t    cfg;
    uint32_t n, sent, period_us, next_us, hold_count, pio_count;
    st_acc_t acc;
} ST;
static char st_msg[PROTO_MAX_PAYLOAD + 1];     /* resultado: core 1 escreve, core 0 manda */
static volatile bool st_msg_ready;

/* ---------------- ring core1 -> core0 ----------------
   Cada slot leva o kind e o tamanho do pacote: frames de medicao (20),
   detalhes (16) e frames de duracao (40) dividem o mesmo anel, na ordem. */
typedef struct { uint8_t kind, len; uint8_t b[SLOT_LEN]; } slot_t;
static slot_t ring[RING_N];
static volatile uint32_t ring_wr, ring_rd;

static void ring_put(uint8_t kind, const uint8_t *payload, uint8_t len) {
    uint32_t w = ring_wr;
    if (w - ring_rd >= RING_N) { st_ring_ovf++; return; }
    slot_t *sl = &ring[w % RING_N];
    sl->kind = kind; sl->len = len;
    memcpy(sl->b, payload, len);
    __dmb();
    ring_wr = w + 1;
}

static void frame_put(uint8_t type, uint8_t mode, uint32_t seq, uint32_t t0, uint32_t t1, uint32_t lat) {
    uint8_t f[FRAME_LEN];
    f[0] = type; f[1] = mode; f[2] = 0; f[3] = sess_cur;
    memcpy(f + 4,  &seq, 4);
    memcpy(f + 8,  &t0,  4);
    memcpy(f + 12, &t1,  4);
    memcpy(f + 16, &lat, 4);
    ring_put(PROTO_KIND_FRAME, f, FRAME_LEN);
}

/* ---------------- detalhes do report (F3, core 1) ---------------- */
static det_t    DT;
static uint32_t det_cur_edge;          /* indice da borda T1 em pair_t1 agora */

static void det_emit(uint32_t seq, const det_pkt_t *p) {
    uint8_t f[DET_FRAME_LEN];
    det_frame(f, sess_cur, seq, p);
    ring_put(PROTO_KIND_DETAIL, f, DET_FRAME_LEN);
}

static uint8_t det_axis(const cfg_t *c) { return c->mode == 1 ? DET_F_MOTION : DET_F_CLICK; }

/* Le tudo o que a UART ja recebeu. Bytes com erro de quadro/paridade/quebra
   contam como pacote ruim; o receptor se realinha no proximo 0xA5. */
static void det_drain(uint32_t now) {
    uart_hw_t *u = uart_get_hw(uart1);
    while (!(u->fr & UART_UARTFR_RXFE_BITS)) {
        uint32_t dr = u->dr;
        if (dr & (UART_UARTDR_OE_BITS | UART_UARTDR_BE_BITS | UART_UARTDR_PE_BITS | UART_UARTDR_FE_BITS)) DT.bad++;
        else det_byte(&DT, (uint8_t)dr, now);
    }
}

/* ---------------- duracao do pressionamento (F4, core 1) ---------------- */
static hold_t H;

static void hold_emit(const hold_ev_t *e) {
    uint8_t f[HOLD_FRAME_LEN];
    hold_frame(f, sess_cur, e);
    ring_put(PROTO_KIND_HOLD, f, HOLD_FRAME_LEN);
}

static void emit(uint8_t type, uint32_t seq, uint32_t t0, uint32_t t1, uint32_t lat) {
    frame_put(type, cfg.mode, seq, t0, t1, lat);
    if (type == FT_SAMPLE) det_sample(&DT, seq, det_cur_edge, time_us_32());
}

/* ---------------- hardware ---------------- */
static const uint sm_pin[3] = { PIN_T0, PIN_T1_CLICK, PIN_T1_MOTION };

static void update_timing(void) {
    hz_sys = clock_get_hz(clk_sys);
    pair_config(&P, &cfg, hz_sys);
    hold_config(&H, &cfg, hz_sys);
}

/* Durante o autoteste o caminho normal usa a configuracao e o pareamento dele. */
static const cfg_t *cur_cfg(void)  { return ST.on ? &ST.cfg : &cfg; }
static pair_t      *cur_pair(void) { return ST.on ? &PS : &P; }

static void sm_setup(uint sm, uint pin, bool rising) {
    uint off = rising ? off_rise : off_fall;
    pio_sm_config c = rising ? edge_rise_program_get_default_config(off)
                             : edge_fall_program_get_default_config(off);
    sm_config_set_jmp_pin(&c, pin);
    sm_config_set_fifo_join(&c, PIO_FIFO_JOIN_RX);      /* RX FIFO de 8 palavras */
    sm_config_set_clkdiv(&c, 1.0f);

    bool hi = gpio_get(pin);                            /* comeca no estado certo: sem evento falso */
    uint rel = rising ? (hi ? edge_rise_offset_hi : edge_rise_offset_lo)
                      : (hi ? edge_fall_offset_hi : edge_fall_offset_lo);
    pio_sm_init(pio, sm, off + rel, &c);                /* limpa FIFOs, seta PC */
    pio_sm_exec(pio, sm, pio_encode_mov_not(pio_x, pio_null));   /* X = 0xFFFFFFFF */
}

static void hw_restart(bool enable) {
    const cfg_t *c = cur_cfg();
    bool hold = c->mode == HOLD_MODE;
    pio_set_sm_mask_enabled(pio, 0xF, false);

    for (int i = 0; i < 3; i++) {
        pio_gpio_init(pio, sm_pin[i]);
        pio_sm_set_consecutive_pindirs(pio, i, sm_pin[i], 1, false);
        gpio_disable_pulls(sm_pin[i]);
    }
    if (c->t0pull == PULL_UP)   gpio_pull_up(PIN_T0);
    if (c->t0pull == PULL_DOWN) gpio_pull_down(PIN_T0);
    /* T1 (ativos em alto, saidas push-pull do CH32): pull-down fraco para nao
       flutuar com o CH32 desligado, em reset ou sem fio, quando ruido viraria
       T1. Com o CH32 ligado ele nao muda nada. RP2350 A2, erratum E9: depois
       de o pino ir a alto e o driver sair, o pull-down interno pode nao o
       trazer de volta (fica perto de 2 V, parado). O pior caso e um T1 preso,
       sem bordas; para garantir o nivel, um resistor externo (README). */
    gpio_pull_down(PIN_T1_CLICK);
    gpio_pull_down(PIN_T1_MOTION);
    busy_wait_us(200);                                   /* deixa o nivel assentar antes de ler */

    sm_setup(SM_T0,  PIN_T0,        c->t0_rising);
    sm_setup(SM_CLK, PIN_T1_CLICK,  T1_RISING);
    if (hold) {
        sm_setup(SM_T1F, PIN_T1_CLICK, !T1_RISING);          /* duas SMs no mesmo pino: cada uma ve uma borda */
        sm_setup(SM_T0R, PIN_T0,       !c->t0_rising);
    } else {
        sm_setup(SM_MOT, PIN_T1_MOTION, T1_RISING);
    }
    pio->fdebug = 0xFu << PIO_FDEBUG_RXSTALL_LSB;          /* W1C; pio_sm_init nao limpa */

    pair_restart(cur_pair());
    hold_restart(&H);
    if (enable) pio_enable_sm_mask_in_sync(pio, hold ? 0xF : 0x7);   /* mesma base de tempo em todas */
}

/* ---------------- core 1 ---------------- */
static void clear_stats(void) {
    pair_clear_stats(&P);
    hold_clear_stats(&H);
    det_clear_stats(&DT);
    st_fifo_full = st_ring_ovf = 0;
    st_stall_t0 = st_stall_t1 = 0;
}

/* Gerador no PIO1: GP6/GP7 saem baixos. */
static void gen_on(void) {
    pio_sm_set_enabled(gen, SM_GEN, false);
    pio_sm_config c = selftest_gen_program_get_default_config(off_gen);
    sm_config_set_set_pins(&c, ST_PIN_A, 2);
    sm_config_set_fifo_join(&c, PIO_FIFO_JOIN_TX);
    sm_config_set_clkdiv(&c, 1.0f);
    pio_gpio_init(gen, ST_PIN_A);
    pio_gpio_init(gen, ST_PIN_B);
    pio_sm_init(gen, SM_GEN, off_gen, &c);
    pio_sm_set_pins_with_mask(gen, SM_GEN, 0, (1u << ST_PIN_A) | (1u << ST_PIN_B));
    pio_sm_set_consecutive_pindirs(gen, SM_GEN, ST_PIN_A, 2, true);
    pio_sm_set_enabled(gen, SM_GEN, true);
}

/* GP6/GP7 soltos: com os jumpers no lugar, nao podem pesar no T0 nem no T1
   da medicao normal. Sem pull (o pad sai do reset com pull-down, que brigaria
   pelo jumper com o pull-up do T0) e sem buffer de entrada (o erratum E9 do
   RP2350 e uma fuga pelo buffer de entrada). Tambem no boot. */
static void gen_off(void) {
    pio_sm_set_enabled(gen, SM_GEN, false);
    pio_sm_set_consecutive_pindirs(gen, SM_GEN, ST_PIN_A, 2, false);
    const uint pins[2] = { ST_PIN_A, ST_PIN_B };
    for (int i = 0; i < 2; i++) {
        gpio_init(pins[i]);                 /* SIO, entrada */
        gpio_disable_pulls(pins[i]);
        gpio_set_input_enabled(pins[i], false);
    }
}

static void st_emit(uint8_t type, uint32_t seq, uint32_t t0, uint32_t t1, uint32_t lat) {
    (void)seq; (void)lat;
    st_acc_frame(&ST.acc, type, t0, t1);
}

static void st_publish(void) {
    __dmb();
    st_msg_ready = true;
}

static void st_begin(uint32_t n, uint32_t delay_us) {
    update_timing();
    selftest_cfg(delay_us, &ST.cfg);
    memset(&PS, 0, sizeof PS);
    PS.emit = st_emit;
    pair_config(&PS, &ST.cfg, hz_sys);
    uint32_t cycles = selftest_cycles(delay_us, hz_sys);
    st_acc_init(&ST.acc, n, cycles);
    ST.n = n; ST.sent = 0;
    ST.period_us  = selftest_period_us(delay_us);
    ST.pio_count  = selftest_pio_count(cycles);
    ST.hold_count = (uint32_t)((uint64_t)ST_HOLD_US * hz_sys / 1000000ull);
    gen_on();
    ST.on = true;
    hw_restart(true);
    ST.next_us = time_us_32() + ST_SETTLE_US;
}

static void st_finish(bool aborted) {
    pio_set_sm_mask_enabled(pio, 0xF, false);
    gen_off();
    st_report(&ST.acc, PS.stray, aborted, hz_sys, st_msg, sizeof st_msg);
    ST.on = false;
    hw_restart(false);               /* pinos e pareamento do usuario de volta, parado */
    st_publish();
}

/* Um par por periodo; o atraso sai exato do PIO, o instante do par nao importa. */
static void st_step(uint32_t now) {
    if ((int32_t)(now - ST.next_us) < 0) return;
    if (ST.sent < ST.n) {
        pio_sm_put(gen, SM_GEN, ST.pio_count);
        pio_sm_put(gen, SM_GEN, ST.hold_count);
        ST.sent++;
        ST.next_us += ST.period_us;
    } else {
        st_finish(false);            /* um periodo depois do ultimo par: tudo ja chegou */
    }
}

static void handle_cmd(const cmd_t *c) {
    /* Qualquer comando interrompe o autoteste antes de rodar. */
    if (ST.on) st_finish(true);
    switch (c->op) {
    case CMD_RESET:
        cfg = CFG_DEFAULT; g_running = false; clear_stats();
        update_timing(); hw_restart(false);
        break;
    case CMD_CONF:
        cfg = c->cfg; update_timing(); hw_restart(g_running);
        det_reset(&DT, det_axis(&cfg));
        break;
    case CMD_STOP:
        g_running = false; pio_set_sm_mask_enabled(pio, 0xF, false); pair_stop(&P); hold_stop(&H);
        break;
    case CMD_START:
        clear_stats();
        __dmb();
        sess_cur = c->sess;                    /* depois de zerar: STAT com este numero ja vem zerado */
        update_timing(); hw_restart(true); g_running = true;
        det_reset(&DT, det_axis(&cfg));
        break;
    case CMD_SELFTEST:
        /* O core 0 ja recusou com a medicao rodando; isto cobre um START na fila. */
        if (g_running) { snprintf(st_msg, sizeof st_msg, "#SELFTEST falhou motivo=medindo"); st_publish(); }
        else st_begin(c->n, c->delay_us);
        break;
    }
}

static void measure_loop(void) {
    gpio_init(PICO_DEFAULT_LED_PIN); gpio_set_dir(PICO_DEFAULT_LED_PIN, GPIO_OUT);
    uint32_t next_blink = 0;
    for (;;) {
        uint32_t now = time_us_32();
        if ((int32_t)(now - next_blink) >= 0) { gpio_put(PICO_DEFAULT_LED_PIN, !gpio_get(PICO_DEFAULT_LED_PIN)); next_blink = now + 500000; }

        cmd_t cmd;
        while (cmdq_pop(&g_q, &cmd)) handle_cmd(&cmd);
        det_drain(now);                                  /* sempre: a UART nao espera a medicao */
        if (ST.on) st_step(now);
        if (!g_running && !ST.on) { tight_loop_contents(); continue; }

        const cfg_t *cc = cur_cfg();
        if (cc->mode == HOLD_MODE) {
            /* modo h: as 4 filas vao para o hold.c, que as poe em ordem */
            if (pio_sm_is_rx_fifo_full(pio, SM_T0)) st_fifo_full++;
            uint32_t mt0 = (1u << (PIO_FDEBUG_RXSTALL_LSB + SM_T0)) | (1u << (PIO_FDEBUG_RXSTALL_LSB + SM_T0R));
            uint32_t mt1 = (1u << (PIO_FDEBUG_RXSTALL_LSB + SM_CLK)) | (1u << (PIO_FDEBUG_RXSTALL_LSB + SM_T1F));
            uint32_t fdh = pio->fdebug & (mt0 | mt1);
            if (fdh) {
                if (fdh & mt0) st_stall_t0++;
                if (fdh & mt1) st_stall_t1++;
                pio->fdebug = fdh;                               /* W1C */
            }
            static const uint8_t ev_of[4] = { HEV_T0_PRESS, HEV_T1_RISE, HEV_T1_FALL, HEV_T0_RELEASE };
            for (uint sm = 0; sm < 4; sm++)
                while (!pio_sm_is_rx_fifo_empty(pio, sm)) hold_edge(&H, ev_of[sm], ~pio_sm_get(pio, sm), time_us_32());
            hold_poll(&H, time_us_32());
            continue;
        }
        pair_t *pp = cur_pair();
        uint t1sm = cc->mode ? SM_MOT : SM_CLK;
        uint off  = cc->mode ? SM_CLK : SM_MOT;

        /* No autoteste uma perda aparece no veredito (falta amostra), nao nos
           contadores da medicao. */
        if (!ST.on && pio_sm_is_rx_fifo_full(pio, SM_T0)) st_fifo_full++;
        uint32_t m0 = 1u << (PIO_FDEBUG_RXSTALL_LSB + SM_T0), m1 = 1u << (PIO_FDEBUG_RXSTALL_LSB + t1sm);
        uint32_t fd = pio->fdebug & (m0 | m1);
        if (fd) {
            if (!ST.on && (fd & m0)) st_stall_t0++;
            if (!ST.on && (fd & m1)) st_stall_t1++;
            pio->fdebug = fd;                                /* W1C */
        }
        while (!pio_sm_is_rx_fifo_empty(pio, SM_T0))  pair_t0(pp, ~pio_sm_get(pio, SM_T0), time_us_32());   /* T0 primeiro */
        while (!pio_sm_is_rx_fifo_empty(pio, t1sm)) {
            uint32_t t = ~pio_sm_get(pio, t1sm);                                          /* ~X = contagem crescente */
            if (!ST.on) det_cur_edge = det_edge(&DT, time_us_32());                       /* antes: a amostra sai no pair_t1 */
            pair_t1(pp, t);
        }
        while (!pio_sm_is_rx_fifo_empty(pio, off))    (void)pio_sm_get(pio, off);             /* eixo nao testado */

        pair_poll(pp, time_us_32(), gpio_get(PIN_T0) == cc->t0_rising);   /* depois dos FIFOs */
        if (!ST.on) det_poll(&DT, time_us_32());
    }
}

/* ---------------- USB / protocolo (core 0) ---------------- */
static void usb_write(const void *p, int n) {
    if (n > 0 && stdio_usb_connected()) stdio_usb.out_chars((const char *)p, n);   /* binario, sem CRLF */
}

static void reply(const char *fmt, ...) {
    char b[PROTO_MAX_PAYLOAD + 1];     /* o #STAT com tudo no maximo tem 225 */
    uint8_t pkt[PROTO_MAX_PACKET];
    va_list ap; va_start(ap, fmt);
    int n = vsnprintf(b, sizeof b, fmt, ap);
    va_end(ap);
    if (n < 0) return;
    if (n > (int)sizeof b - 1) n = sizeof b - 1;
    usb_write(pkt, (int)proto_pack(PROTO_KIND_TEXT, b, (size_t)n, pkt));
}

static void send_stat(void) {
    unsigned sess = sess_cur;                  /* antes dos contadores (ver handle_cmds) */
    __dmb();
    /* modo h: contadores do hold.c; fila cheia do hold conta como fifo_full */
    bool h = cfg.mode == HOLD_MODE;
    reply("#STAT run=%u mode=%c ok=%lu timeouts=%lu drops=%lu order=%lu stray=%lu bounce=%lu fifo_full=%lu ring_ovf=%lu"
          " stall_t0=%lu stall_t1=%lu sess=%u hz=%lu",
          g_running, "cmh"[cfg.mode < 3 ? cfg.mode : 0],
          (unsigned long)(h ? H.ok : P.ok), (unsigned long)(h ? H.to : P.to), (unsigned long)(h ? H.drop : P.drop),
          (unsigned long)(h ? H.order : P.order), (unsigned long)(h ? H.stray : P.stray),
          (unsigned long)(h ? H.bounce : P.bounce), (unsigned long)(st_fifo_full + (h ? H.qovf : 0)),
          (unsigned long)st_ring_ovf,
          (unsigned long)st_stall_t0, (unsigned long)st_stall_t1, sess, (unsigned long)hz_sys);
    /* Detalhes do report (F3), numa linha propria: o #STAT ja chega perto dos 240. */
    reply("#DET on=%u ok=%lu lost=%lu bad=%lu gap=%lu sess=%u",
          DT.seen, (unsigned long)DT.ok, (unsigned long)DT.lost, (unsigned long)DT.bad,
          (unsigned long)DT.gap, sess);
}

/* Poe o comando na fila. Cheia (o core 1 parado por mais de 7 comandos, o
   que nao deve acontecer): responde #ERR e o comando nao vale. */
static bool enqueue(uint8_t op, uint8_t sess, const cfg_t *c) {
    cmd_t m;
    memset(&m, 0, sizeof m);
    m.op = op; m.sess = sess;
    if (c) m.cfg = *c;
    if (cmdq_push(&g_q, &m)) return true;
    reply("#ERR ocupado");
    return false;
}

static void handle_line(char *s) {
    if (!strcmp(s, "VERSION"))      reply("#VER " FW_VERSION);
    else if (!strcmp(s, "STAT"))    send_stat();
    else if (!strcmp(s, "START")) {
        static uint8_t last;                    /* so o core 0 conta */
        uint8_t next = session_next(last);
        if (enqueue(CMD_START, next, NULL)) { last = next; reply("#ACK START %u", last); }
    }
    else if (!strcmp(s, "STOP"))  { if (enqueue(CMD_STOP,  0, NULL)) reply("#ACK STOP"); }
    else if (!strcmp(s, "RESET")) { if (enqueue(CMD_RESET, 0, NULL)) reply("#ACK RESET"); }
    else if (!strncmp(s, "SELFTEST ", 9)) {
        static const char *const err[] = { "", "sintaxe", "faixa" };
        uint32_t n, d;
        int r = selftest_parse(s + 9, &n, &d);
        if (r != ST_PARSE_OK) { reply("#ERR SELFTEST %s", err[r]); return; }
        if (g_running)        { reply("#ERR SELFTEST medindo"); return; }
        cmd_t m;
        memset(&m, 0, sizeof m);
        m.op = CMD_SELFTEST; m.n = n; m.delay_us = d;
        if (!cmdq_push(&g_q, &m)) { reply("#ERR ocupado"); return; }
        /* O resultado (#SELFTEST ...) vem depois, quando o core 1 terminar. */
        reply("#ACK SELFTEST %lu %lu", (unsigned long)n, (unsigned long)d);
    }
    else if (!strncmp(s, "CONF ", 5)) {
        static const char *const err[] = { "", "sintaxe", "pull", "faixa" };
        cfg_t c;
        int r = conf_parse(s + 5, &c);
        if (r != CONF_OK) { reply("#ERR CONF %s", err[r]); return; }
        char echo[80];
        conf_echo(echo, sizeof echo, &c);
        if (enqueue(CMD_CONF, 0, &c)) reply("#ACK CONF %s", echo);
    }
    else reply("#ERR comando desconhecido");
}

/* Slot de ate 40 bytes -> pacote de no maximo 40 + 6 + 1 (COBS) + 1 (0x00). */
#define FRAME_PACKET_MAX (SLOT_LEN + 8)

static void drain_frames(void) {
    static uint8_t out[FRAME_PACKET_MAX * 16];
    int n = 0, len = 0;
    uint32_t w = ring_wr; __dmb();
    while (n < 16 && ring_rd != w) {
        const slot_t *sl = &ring[ring_rd % RING_N];
        len += (int)proto_pack(sl->kind, sl->b, sl->len, out + len);
        __dmb();
        ring_rd = ring_rd + 1;
        n++;
    }
    usb_write(out, len);
}

static void usb_loop(void) {
    char line[96]; unsigned len = 0;
    for (;;) {
        char rx[64];
        int n = stdio_usb.in_chars(rx, sizeof rx);          /* nao bloqueante */
        for (int i = 0; i < n; i++) {
            char ch = rx[i];
            if (ch == '\n' || ch == '\r') {
                if (len) { line[len] = 0; handle_line(line); len = 0; }
            } else if (len < sizeof line - 1) line[len++] = ch;
        }
        drain_frames();
        if (st_msg_ready) { reply("%s", st_msg); st_msg_ready = false; }
        if (n <= 0 && ring_rd == ring_wr) sleep_us(100);
    }
}

/* ---------------- main ---------------- */
int main(void) {
    stdio_init_all();                                        /* USB CDC: precisa ser no core 0 */
    P.emit = emit;
    H.emit = hold_emit;
    det_init(&DT, det_emit);
    /* UART1 RX no GP5, so recepcao. Pull-up: sem o fio, a linha fica em
       repouso (alto) e nao vira lixo. */
    uart_init(uart1, DET_UART_BAUD);
    uart_set_format(uart1, 8, 1, UART_PARITY_NONE);
    uart_set_fifo_enabled(uart1, true);
    gpio_set_function(DET_PIN_RX, GPIO_FUNC_UART);
    gpio_pull_up(DET_PIN_RX);
    off_rise = pio_add_program(pio, &edge_rise_program);
    off_fall = pio_add_program(pio, &edge_fall_program);
    off_gen  = pio_add_program(gen, &selftest_gen_program);
    gen_off();                                               /* GP6/GP7 soltos desde o boot */
    update_timing();
    hw_restart(false);                                       /* pronto, parado, aguardando START */
    cmdq_init(&g_q);
    multicore_launch_core1(measure_loop);                    /* pareamento no core 1 */
    usb_loop();
}
