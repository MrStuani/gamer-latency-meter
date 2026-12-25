/* Medidor de Latência — testes do pareamento T0 -> T1 e do CONF do RP2350.
 *
 * Compila no PC com gcc, sem o pico-sdk: measure.c é puro.
 * Rodar com:  node tests/measure.test.mjs
 */

#include <stdio.h>
#include <string.h>
#include "measure.h"

static int pass = 0, fail = 0;

#define CHECK(name, cond, ...)                                   \
    do {                                                         \
        if (cond) pass++;                                        \
        else { fail++; printf("FAIL %s\n      ", name);          \
               printf(__VA_ARGS__); printf("\n"); }              \
    } while (0)

/* ---------- frames capturados ---------- */
typedef struct { uint8_t type; uint32_t seq, t0, t1, lat; } frame_t;
static frame_t F[64];
static int nf;

static void cap(uint8_t type, uint32_t seq, uint32_t t0, uint32_t t1, uint32_t lat) {
    if (nf < 64) F[nf] = (frame_t){ type, seq, t0, t1, lat };
    nf++;
}

/* 150 MHz: 1 contagem = 2 ciclos = 13,33 ns; 75 contagens = 1 µs. */
#define HZ        150000000u
#define US(x)     ((uint32_t)(x) * 75u)

static pair_t P;

static void setup(const char *conf) {
    cfg_t c;
    int r = conf_parse(conf, &c);
    if (r != CONF_OK) { printf("setup: CONF \"%s\" -> %d\n", conf, r); fail++; }
    memset(&P, 0, sizeof P);
    P.emit = cap;
    nf = 0;
    pair_config(&P, &c, HZ);
    pair_restart(&P);
}

static void test_conf(void) {
    cfg_t c;
    char echo[80];

    CHECK("CONF valido", conf_parse("up f m 200000 100000", &c) == CONF_OK &&
          c.t0pull == PULL_UP && !c.t0_rising && c.mode == 1 &&
          c.holdoff_us == 200000 && c.timeout_us == 100000, "pull=%u", c.t0pull);
    conf_echo(echo, sizeof echo, &c);
    CHECK("eco do CONF", !strcmp(echo, "up f m 200000 100000 5000 5000 2000000"), "\"%s\"", echo);
    CHECK("CONF de 5 campos usa repouso e silencio padrao", c.rest_us == 5000 && c.quiet_us == 5000,
          "rest=%u quiet=%u", c.rest_us, c.quiet_us);

    CHECK("CONF de 7 campos", conf_parse("f r c 200000 100000 0 2000", &c) == CONF_OK &&
          c.rest_us == 0 && c.quiet_us == 2000, "rest=%u quiet=%u", c.rest_us, c.quiet_us);
    conf_echo(echo, sizeof echo, &c);
    CHECK("eco do CONF de 7 campos", !strcmp(echo, "f r c 200000 100000 0 2000 2000000"), "\"%s\"", echo);
    CHECK("CONF de 6 campos", conf_parse("f r c 200000 100000 0", &c) == CONF_ERR_SYNTAX, "-");
    CHECK("CONF repouso max", conf_parse("f r c 0 100000 1000001 0", &c) == CONF_ERR_RANGE, "-");
    CHECK("CONF silencio max", conf_parse("f r c 0 100000 0 1000001", &c) == CONF_ERR_RANGE, "-");

    CHECK("CONF sintaxe", conf_parse("f r c 200000", &c) == CONF_ERR_SYNTAX, "-");
    CHECK("CONF pull", conf_parse("x r c 200000 100000", &c) == CONF_ERR_PULL, "-");
    CHECK("CONF borda", conf_parse("f x c 200000 100000", &c) == CONF_ERR_RANGE, "-");
    CHECK("CONF eixo", conf_parse("f r x 200000 100000", &c) == CONF_ERR_RANGE, "-");
    CHECK("CONF holdoff max", conf_parse("f r c 1000001 100000", &c) == CONF_ERR_RANGE, "-");
    CHECK("CONF timeout min", conf_parse("f r c 0 99", &c) == CONF_ERR_RANGE, "-");
    /* lat_ns e u32: satura em 4,29 s. Timeout acima de 4 s mediria latencias
       que o frame nao consegue carregar. */
    CHECK("CONF timeout 4 s aceito", conf_parse("f r c 0 4000000", &c) == CONF_OK, "-");
    CHECK("CONF timeout acima de 4 s", conf_parse("f r c 0 4000001", &c) == CONF_ERR_RANGE, "-");

    cfg_t d = CFG_DEFAULT_INIT;
    conf_echo(echo, sizeof echo, &d);
    CHECK("eco do default", !strcmp(echo, "f r c 200000 100000 5000 5000 2000000"), "\"%s\"", echo);
}

static void test_pairing(void) {
    setup("f r c 200000 100000 0 0");
    pair_t0(&P, US(1000), 0);
    pair_t1(&P, US(1000) + US(849));
    CHECK("MEASURE", nf == 1 && F[0].type == FT_SAMPLE && F[0].seq == 1 && F[0].lat == 849000,
          "nf=%d type=%u lat=%u", nf, F[0].type, F[0].lat);

    pair_t0(&P, US(1000) + US(150000), 1);            /* 150 ms: dentro do holdoff */
    pair_t1(&P, US(1000) + US(150500));
    CHECK("holdoff ignora T0", nf == 1 && P.stray == 1, "nf=%d stray=%u", nf, P.stray);

    pair_t0(&P, US(300000), 2);
    pair_t0(&P, US(600000), 3);
    CHECK("DROPPED", nf == 2 && F[1].type == FT_DROPPED && F[1].seq == 2 && P.drop == 1,
          "nf=%d type=%u", nf, F[1].type);

    pair_t1(&P, US(600000) - 10);                     /* T1 anterior ao T0 pendente */
    CHECK("ORDER", nf == 3 && F[2].type == FT_ORDER && F[2].seq == 3 && P.order == 1,
          "nf=%d type=%u", nf, F[2].type);

    pair_t0(&P, US(900000), 1000);
    pair_poll(&P, 1000 + 100000, false);
    CHECK("sem TIMEOUT no limite", nf == 3, "nf=%d", nf);
    pair_poll(&P, 1000 + 100001, false);
    CHECK("TIMEOUT", nf == 4 && F[3].type == FT_TIMEOUT && F[3].seq == 4 && P.to == 1,
          "nf=%d type=%u", nf, F[3].type);

    pair_stop(&P);
    CHECK("ticks_to_ns satura", ticks_to_ns(0xFFFFFFFFu, HZ) == 0xFFFFFFFFu, "-");
    CHECK("timeout maximo cabe no lat_ns",
          ticks_to_ns(US(CONF_TIMEOUT_MAX_US), HZ) == CONF_TIMEOUT_MAX_US * 1000u, "lat=%u",
          ticks_to_ns(US(CONF_TIMEOUT_MAX_US), HZ));
}

/* T0 precisa ficar rest_us em repouso antes de rearmar: o bounce ao soltar
   (bordas ativas depois do holdoff) nao vira medicao. Tempo em µs; o
   timestamp do PIO acompanha (US()). */
#define T0(now)  pair_t0(&P, US(now), (now))

static void test_rest(void) {
    setup("f r c 0 100000 5000 0");                  /* holdoff 0: so o repouso filtra */
    pair_poll(&P, 0, false);
    pair_poll(&P, 4000, false);
    T0(4000);
    CHECK("T0 sem 5 ms de repouso e ignorado", !P.pend && P.bounce == 1 && nf == 0,
          "pend=%d bounce=%u", P.pend, P.bounce);

    pair_poll(&P, 8999, false);                      /* a borda reinicia o repouso */
    T0(8999);
    CHECK("borda reinicia a contagem do repouso", !P.pend && P.bounce == 2, "pend=%d bounce=%u", P.pend, P.bounce);

    pair_poll(&P, 14000, false);
    T0(14000);
    CHECK("T0 apos 5 ms de repouso e aceito", P.pend && P.bounce == 2, "pend=%d bounce=%u", P.pend, P.bounce);
    pair_poll(&P, 14010, true);                      /* botao segurado */
    pair_t1(&P, US(14800));
    CHECK("MEASURE com repouso", nf == 1 && F[0].type == FT_SAMPLE, "nf=%d", nf);

    /* soltou em 300 ms com bounce */
    pair_poll(&P, 300000, false);
    T0(301000);
    pair_poll(&P, 301010, false);
    T0(303000);
    pair_poll(&P, 307900, false);
    T0(307900);
    CHECK("bounce ao soltar e ignorado", !P.pend && P.bounce == 5 && nf == 1, "pend=%d bounce=%u nf=%d",
          P.pend, P.bounce, nf);
    pair_poll(&P, 312900, false);
    T0(312900);
    CHECK("rearma apos 5 ms de repouso", P.pend, "pend=%d", P.pend);
    pair_t1(&P, US(313500));

    /* a leitura do pino ve o nivel ativo antes do FIFO entregar a borda */
    pair_poll(&P, 400000, false);
    pair_poll(&P, 405000, false);
    pair_poll(&P, 405002, true);
    T0(405001);
    CHECK("borda lida depois do nivel ativo ainda vale", P.pend, "pend=%d bounce=%u", P.pend, P.bounce);
    pair_t1(&P, US(405500));

    pair_restart(&P);
    T0(500000);
    CHECK("depois de rearmar as SMs espera o repouso", !P.pend, "pend=%d", P.pend);

    setup("f r c 0 100000 0 0");
    T0(10);
    CHECK("repouso 0 desliga a regra", P.pend && P.bounce == 0, "pend=%d", P.pend);
}

/* Movimento continuo: com T1 chegando a cada 125 µs, um T0 casaria com o
   pulso de um movimento anterior. O T0 so vale depois de quiet_us sem T1 do
   eixo; senao vira ORDER (um T1 veio antes dele). */
static void test_quiet(void) {
    setup("f r m 0 100000 0 5000");
    pair_t1(&P, US(1000));
    T0(4000);
    CHECK("T0 logo apos um T1 vira ORDER", !P.pend && nf == 1 && F[0].type == FT_ORDER && F[0].seq == 1 &&
          F[0].t0 == US(4000) && F[0].t1 == US(1000) && P.order == 1,
          "pend=%d nf=%d type=%u", P.pend, nf, F[0].type);
    pair_t1(&P, US(4500));
    CHECK("T0 rejeitado nao fica pendente", P.stray == 2 && nf == 1, "stray=%u nf=%d", P.stray, nf);

    T0(9501);                                        /* 5,001 ms depois do ultimo T1 */
    pair_t1(&P, US(9900));
    CHECK("T0 depois de 5 ms sem T1 mede", nf == 2 && F[1].type == FT_SAMPLE && F[1].seq == 2 &&
          F[1].lat == 399000, "nf=%d type=%u lat=%u", nf, F[1].type, F[1].lat);

    T0(12000);                                       /* o T1 que acabou de casar tambem conta */
    CHECK("T1 casado tambem conta para o silencio", nf == 3 && F[2].type == FT_ORDER, "nf=%d", nf);

    pair_restart(&P);                                /* SMs rearmadas: nova base de tempo */
    T0(13000);
    CHECK("rearmar esquece o ultimo T1", P.pend, "pend=%d", P.pend);

    setup("f r m 0 100000 0 0");
    pair_t1(&P, US(1000));
    T0(1001);
    CHECK("silencio 0 desliga a regra", P.pend, "pend=%d", P.pend);
}

/* O contador do PIO da a volta em 2^32 contagens (57,27 s a 150 MHz). Um clique
   que caia uma volta depois do anterior nao pode ser tomado por repique. */
static void test_volta_do_contador(void) {
    for (uint32_t ms = 56900; ms <= 57900; ms += 20) {
        setup("up f c 200000 100000");
        uint32_t now = 1000000;
        pair_poll(&P, now, false); pair_poll(&P, now + 10000, false); now += 10000;
        pair_t0(&P, 5000, now); pair_t1(&P, 5000 + US(300));
        for (uint32_t e = 100; e < ms; e += 100) pair_poll(&P, now + e * 1000, false);
        uint32_t t = 5000u + ms * 75000u;                    /* da a volta */
        pair_t0(&P, t, now + ms * 1000); pair_t1(&P, t + US(300));
        CHECK("clique uma volta depois e medido", nf == 2 && F[1].type == FT_SAMPLE,
              "%u ms: frames=%d stray=%u", ms, nf, P.stray);
    }
    /* T1 de uma volta atras nao vira ORDER */
    setup("up f m 200000 100000");
    pair_poll(&P, 1000, false); pair_poll(&P, 11000, false);
    pair_t1(&P, 100);
    for (uint32_t s = 1; s <= 57; s++) pair_poll(&P, s * 1000000, false);
    pair_t0(&P, 100 + US(1000), 57267000); pair_t1(&P, 100 + US(1300));
    CHECK("T1 antigo nao vira ORDER", nf == 1 && F[0].type == FT_SAMPLE, "frames=%d order=%u", nf, P.order);
    /* o holdoff e o silencio normais continuam valendo */
    setup("up f c 200000 100000 0 5000");
    pair_poll(&P, 1000, false);
    pair_t0(&P, 0, 1000); pair_t1(&P, US(300)); pair_poll(&P, 101000, false);
    pair_t0(&P, US(100000), 101000);
    CHECK("holdoff continua valendo", nf == 1 && !P.pend, "frames=%d", nf);
}

/* Numero de sessao (f[3] do frame): o core 0 decide no START, u8 sem o 0, que
   e o que o firmware v2.0.x manda e o app le como "sem numero". */
static void test_session_next(void) {
    CHECK("sessao 0 -> 1", session_next(0) == 1, "%u", session_next(0));
    CHECK("sessao 1 -> 2", session_next(1) == 2, "%u", session_next(1));
    CHECK("sessao 254 -> 255", session_next(254) == 255, "%u", session_next(254));
    CHECK("sessao 255 pula o 0", session_next(255) == 1, "%u", session_next(255));
}

/* E3: fila de comandos core 0 -> core 1. A ordem de envio vale (a mascara
   antiga rodava sempre STOP antes de START) e cada CONF leva a sua config. */
static void test_cmdq(void) {
    cmdq_t q; cmd_t c, o;
    cmdq_init(&q);
    CHECK("fila vazia", !cmdq_pop(&q, &o), "%d", 0);

    memset(&c, 0, sizeof c);
    c.op = CMD_START; c.sess = 7; cmdq_push(&q, &c);
    c.op = CMD_STOP;  c.sess = 0; cmdq_push(&q, &c);
    CHECK("START antes de STOP: START sai primeiro", cmdq_pop(&q, &o) && o.op == CMD_START && o.sess == 7, "%u", o.op);
    CHECK("depois o STOP", cmdq_pop(&q, &o) && o.op == CMD_STOP, "%u", o.op);
    c.op = CMD_STOP;  cmdq_push(&q, &c);
    c.op = CMD_START; c.sess = 8; cmdq_push(&q, &c);
    CHECK("STOP antes de START: STOP sai primeiro", cmdq_pop(&q, &o) && o.op == CMD_STOP, "%u", o.op);
    CHECK("depois o START com o seu numero", cmdq_pop(&q, &o) && o.op == CMD_START && o.sess == 8, "%u", o.sess);

    /* dois CONF seguidos: cada um com a sua config, nenhum sobrescreve o outro */
    cfg_t a, b;
    conf_parse("up f c 200000 100000", &a);
    conf_parse("down r m 50000 20000", &b);
    c.op = CMD_CONF; c.cfg = a; cmdq_push(&q, &c);
    c.op = CMD_CONF; c.cfg = b; cmdq_push(&q, &c);
    CHECK("1o CONF intacto", cmdq_pop(&q, &o) && o.op == CMD_CONF && o.cfg.holdoff_us == 200000 && o.cfg.mode == 0,
          "%lu", (unsigned long)o.cfg.holdoff_us);
    CHECK("2o CONF intacto", cmdq_pop(&q, &o) && o.cfg.holdoff_us == 50000 && o.cfg.mode == 1,
          "%lu", (unsigned long)o.cfg.holdoff_us);

    /* cheia: recusa sem estragar o que ja esta la; da a volta no indice */
    int n = 0;
    c.op = CMD_STOP;
    while (cmdq_push(&q, &c)) n++;
    CHECK("cabem CMDQ_N - 1", n == (int)CMDQ_N - 1, "%d", n);
    for (int i = 0; i < 3 * (int)CMDQ_N; i++) {
        c.sess = (uint8_t)i;
        if (!cmdq_push(&q, &c)) { cmdq_pop(&q, &o); cmdq_push(&q, &c); }
    }
    int k = 0; uint8_t prev = 0; bool ordered = true;
    while (cmdq_pop(&q, &o)) { if (k && o.sess != (uint8_t)(prev + 1)) ordered = false; prev = o.sess; k++; }
    CHECK("depois de dar a volta, em ordem", ordered && k == (int)CMDQ_N - 1, "%d", k);
}

/* RP2040 (Pico comum) a 125 MHz: 1 contagem = 2 ciclos = 16 ns. O pareamento
   usa o hz que recebe; nada pode supor 150 MHz. */
#define HZ40      125000000u
#define US40(x)   ((uint32_t)((x) * 62.5))
static void test_rp2040(void) {
    cfg_t c;
    CHECK("RP2040: 1 contagem = 16 ns", ticks_to_ns(1, HZ40) == 16, "%u", ticks_to_ns(1, HZ40));
    CHECK("RP2040: 1 s", ticks_to_ns(62500000u, HZ40) == 1000000000u, "%u", ticks_to_ns(62500000u, HZ40));
    conf_parse("up f c 200000 100000", &c);
    memset(&P, 0, sizeof P);
    P.emit = cap; nf = 0;
    pair_config(&P, &c, HZ40);
    pair_restart(&P);
    CHECK("RP2040: holdoff de 200 ms em contagens", P.holdoff_ticks == 12500000u, "%lu", (unsigned long)P.holdoff_ticks);
    uint32_t now = 1000000;
    pair_poll(&P, now, false); pair_poll(&P, now + 10000, false); now += 10000;
    pair_t0(&P, 5000, now); pair_t1(&P, 5000 + US40(300));
    CHECK("RP2040: 300 us medidos como 300 us", nf == 1 && F[0].type == FT_SAMPLE && F[0].lat == 300000u,
          "frames=%d lat=%u", nf, nf ? F[0].lat : 0);
    /* a volta do contador e a ~68,7 s a 125 MHz: um clique 60 s depois ainda e medido */
    for (uint32_t e = 100; e < 60000; e += 100) pair_poll(&P, now + e * 1000, false);
    uint32_t t = 5000u + 60000u * 62500u;
    pair_t0(&P, t, now + 60000000u); pair_t1(&P, t + US40(300));
    CHECK("RP2040: clique 60 s depois e medido", nf == 2 && F[1].type == FT_SAMPLE && F[1].lat == 300000u,
          "frames=%d", nf);
}

int main(void) {
    test_cmdq();
    test_rp2040();
    test_conf();
    test_pairing();
    test_rest();
    test_quiet();
    test_volta_do_contador();
    test_session_next();
    printf("%s %d passed, %d failed\n", fail ? "FAIL" : "ok", pass, fail);
    return fail ? 1 : 0;
}
