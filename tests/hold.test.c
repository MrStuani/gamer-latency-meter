/* Medidor de Latência — F4: duração do pressionamento (modo h) no medidor.
 *
 * Compila no PC com gcc, sem o pico-sdk: hold.c e measure.c são puros.
 * Rodar com:  node tests/hold.test.mjs
 */

#include <stdio.h>
#include <string.h>
#include "hold.h"

static int pass = 0, fail = 0;

#define CHECK(name, cond, ...)                                   \
    do {                                                         \
        if (cond) pass++;                                        \
        else { fail++; printf("FAIL %s\n      ", name);          \
               printf(__VA_ARGS__); printf("\n"); }              \
    } while (0)

/* 150 MHz: 75 contagens = 1 µs. */
#define HZ      150000000u
static uint32_t BASE;                       /* contagem no instante 0 (testa a volta) */
#define C(us)   (BASE + (uint32_t)(us) * 75u)

static hold_ev_t E[32];
static int ne;
static void cap(const hold_ev_t *e) { if (ne < 32) E[ne] = *e; ne++; }

static hold_t H;

static void setup(const char *conf, uint32_t base) {
    cfg_t c;
    int r = conf_parse(conf, &c);
    if (r != CONF_OK) { printf("setup: CONF \"%s\" -> %d\n", conf, r); fail++; }
    memset(&H, 0, sizeof H);
    memset(E, 0, sizeof E); ne = 0;
    BASE = base;
    H.emit = cap;
    hold_config(&H, &c, HZ);
    hold_restart(&H);
}

/* borda em us (tempo real), lida do FIFO em us + 2 */
static void ev(int type, uint32_t us) { hold_edge(&H, type, C(us), us + 2); }
static void poll_at(uint32_t us) { hold_poll(&H, us); }

#define KEYCONF "f r h 10000 100000 5000 5000 2000000"

static void test_conf(void) {
    cfg_t c;
    char echo[96];
    CHECK("CONF modo h com 8 campos", conf_parse(KEYCONF, &c) == CONF_OK && c.mode == HOLD_MODE &&
          c.hold_timeout_us == 2000000u, "mode=%u ht=%u", c.mode, c.hold_timeout_us);
    conf_echo(echo, sizeof echo, &c);
    CHECK("eco do CONF h", !strcmp(echo, KEYCONF), "\"%s\"", echo);
    CHECK("CONF h sem o 8º: padrão", conf_parse("f r h 10000 100000 5000 5000", &c) == CONF_OK &&
          c.hold_timeout_us == CFG_HOLD_TIMEOUT_DEFAULT_US, "%u", c.hold_timeout_us);
    CHECK("hold_timeout acima do máximo", conf_parse("f r h 10000 100000 5000 5000 4000001", &c) == CONF_ERR_RANGE, "-");
    CHECK("hold_timeout abaixo do mínimo", conf_parse("f r h 10000 100000 5000 5000 9999", &c) == CONF_ERR_RANGE, "-");
    CHECK("8 campos também no clique", conf_parse("up f c 200000 100000 5000 5000 1000000", &c) == CONF_OK && c.mode == 0, "-");
    CHECK("CONF de 6 campos continua inválido", conf_parse("f r h 10000 100000 5000", &c) == CONF_ERR_SYNTAX, "-");
    CHECK("modo desconhecido", conf_parse("f r x 10000 100000", &c) == CONF_ERR_RANGE, "-");
}

static void test_basic(void) {
    setup(KEYCONF, 1000);
    ev(HEV_T0_PRESS, 10000);
    ev(HEV_T1_RISE, 10500);
    ev(HEV_T0_RELEASE, 90000);
    ev(HEV_T1_FALL, 90500);
    poll_at(90550);
    CHECK("antes da margem nada sai", ne == 0, "ne=%d", ne);
    poll_at(90700);
    CHECK("um pressionamento", ne == 1 && E[0].type == FT_SAMPLE && H.ok == 1, "ne=%d type=%u", ne, E[0].type);
    CHECK("hold_t1 = 80 ms", E[0].hold_t1_ns == 80000000u, "%u", E[0].hold_t1_ns);
    CHECK("hold_t0 = 80 ms", E[0].hold_t0_ns == 80000000u, "%u", E[0].hold_t0_ns);
    CHECK("press = 500 us", E[0].press_ns == 500000u, "%u", E[0].press_ns);
    CHECK("release = +500 us", E[0].release_ns == 500000 && E[0].flags == 0, "%d f=%u", E[0].release_ns, E[0].flags);
    CHECK("timestamps no frame", E[0].t0p == C(10000) && E[0].t1r == C(10500) && E[0].t0r == C(90000) && E[0].t1f == C(90500), "-");
    CHECK("seq 1", E[0].seq == 1, "%u", E[0].seq);
}

/* T1 cai antes do T0: release negativo, com a flag. As filas chegam fora de
   ordem (cada FIFO é lido numa hora): a ordem vem dos timestamps. */
static void test_negative_and_order(void) {
    setup(KEYCONF, 0xFFFF0000u);                         /* atravessa a volta do contador */
    ev(HEV_T1_FALL, 50000);
    ev(HEV_T0_RELEASE, 50300);
    ev(HEV_T1_RISE, 1400);
    ev(HEV_T0_PRESS, 1000);
    poll_at(60000);
    CHECK("fora de ordem: um pressionamento", ne == 1 && E[0].type == FT_SAMPLE, "ne=%d type=%u", ne, E[0].type);
    CHECK("release negativo", E[0].release_ns == -300000 && (E[0].flags & HOLD_F_RELEASE_NEG), "%d f=%u", E[0].release_ns, E[0].flags);
    CHECK("hold_t1 = 48,6 ms", E[0].hold_t1_ns == 48600000u, "%u", E[0].hold_t1_ns);
}

/* Bounce do T0 no aperto e na soltura: um só pressionamento, do primeiro
   aperto à primeira soltura depois do holdoff. */
static void test_bounce(void) {
    setup(KEYCONF, 7);
    ev(HEV_T0_PRESS, 1000);
    ev(HEV_T0_RELEASE, 1100);                            /* bounce: antes do holdoff */
    ev(HEV_T0_PRESS, 1200);
    ev(HEV_T1_RISE, 1600);
    ev(HEV_T0_RELEASE, 60000);
    ev(HEV_T0_PRESS, 60100);                             /* bounce da soltura */
    ev(HEV_T0_RELEASE, 60200);
    ev(HEV_T1_FALL, 60700);
    poll_at(70000);
    CHECK("bounce: um pressionamento", ne == 1 && E[0].type == FT_SAMPLE, "ne=%d", ne);
    CHECK("bounce: do primeiro aperto à primeira soltura válida", E[0].t0p == C(1000) && E[0].t0r == C(60000), "-");
    CHECK("bounce contado", H.bounce == 3, "bounce=%u", H.bounce);
}

static void test_timeouts(void) {
    setup(KEYCONF, 0);
    ev(HEV_T0_PRESS, 1000);
    poll_at(1000 + 100000);
    CHECK("sem T1 dentro do timeout: nada ainda", ne == 0, "ne=%d", ne);
    poll_at(1000 + 100000 + 10);
    CHECK("sem T1: TIMEOUT", ne == 1 && E[0].type == FT_TIMEOUT && E[0].t1r == 0 && H.to == 1, "ne=%d type=%u", ne, E[0].type);

    setup(KEYCONF, 0);
    ev(HEV_T0_PRESS, 1000);
    ev(HEV_T1_RISE, 1500);
    poll_at(1000 + 2000000);
    CHECK("T1 subiu e não desceu: espera o hold_timeout", ne == 0, "ne=%d", ne);
    poll_at(1000 + 2000000 + 10);
    CHECK("hold_timeout: TIMEOUT com o que chegou", ne == 1 && E[0].type == FT_TIMEOUT && E[0].t1r == C(1500) &&
          E[0].press_ns == 500000u, "ne=%d", ne);
}

static void test_order_stray(void) {
    setup(KEYCONF, 0);
    ev(HEV_T1_RISE, 500);
    poll_at(700);
    CHECK("T1 sem T0: stray", H.stray == 1 && ne == 0, "stray=%u", H.stray);
    ev(HEV_T0_PRESS, 2000);                              /* T1 ainda alto */
    poll_at(3000);
    CHECK("T1 já alto no aperto: ORDER", ne == 1 && E[0].type == FT_ORDER && H.order == 1 && E[0].t1r == C(500), "ne=%d", ne);

    setup(KEYCONF, 0);
    ev(HEV_T1_RISE, 1000);
    ev(HEV_T1_FALL, 1200);
    ev(HEV_T0_PRESS, 4000);                              /* T1 há 3 ms: dentro do silêncio de 5 ms */
    poll_at(5000);
    CHECK("T1 no silêncio antes do aperto: ORDER", ne == 1 && E[0].type == FT_ORDER, "ne=%d", ne);
}

/* Repouso: um aperto logo depois da soltura (holdoff 0) não conta. */
static void test_rest(void) {
    setup("f r h 0 100000 5000 0 2000000", 0);
    ev(HEV_T0_PRESS, 1000);  ev(HEV_T1_RISE, 1500);
    ev(HEV_T0_RELEASE, 20000); ev(HEV_T1_FALL, 20500);
    ev(HEV_T0_PRESS, 22000);                             /* 2 ms de repouso < 5 ms */
    ev(HEV_T0_RELEASE, 23000);
    ev(HEV_T0_PRESS, 40000); ev(HEV_T1_RISE, 40400);
    ev(HEV_T0_RELEASE, 60000); ev(HEV_T1_FALL, 60600);
    poll_at(70000);
    CHECK("repouso: dois pressionamentos", ne == 2 && E[0].type == FT_SAMPLE && E[1].type == FT_SAMPLE &&
          E[1].t0p == C(40000), "ne=%d", ne);
    CHECK("repouso: o aperto cedo é bounce", H.bounce >= 1, "bounce=%u", H.bounce);
}

/* T1 não desceu e veio outro aperto: o anterior sai como DROPPED, e o novo
   vira ORDER (o T1 continua alto: não vai haver subida para ele). */
static void test_dropped(void) {
    setup(KEYCONF, 0);
    ev(HEV_T0_PRESS, 1000); ev(HEV_T1_RISE, 1500);
    ev(HEV_T0_RELEASE, 30000);
    ev(HEV_T0_PRESS, 60000);
    poll_at(61000);
    CHECK("DROPPED do anterior e ORDER do novo", ne == 2 && E[0].type == FT_DROPPED && E[0].seq == 1 && H.drop == 1 &&
          E[1].type == FT_ORDER && E[1].seq == 2, "ne=%d t0=%u t1=%u", ne, E[0].type, E[1].type);
    ev(HEV_T1_FALL, 61500);
    ev(HEV_T0_RELEASE, 70000);
    ev(HEV_T0_PRESS, 80000); ev(HEV_T1_RISE, 80400);
    ev(HEV_T0_RELEASE, 100000); ev(HEV_T1_FALL, 100400);
    poll_at(110000);
    CHECK("depois do T1 descer, o próximo aperto mede", ne == 3 && E[2].type == FT_SAMPLE && E[2].seq == 3 &&
          E[2].t1r == C(80400), "ne=%d", ne);
}

/* O contador do PIO dá a volta a cada 2^32/75 us (~57,27 s a 150 MHz): um aperto
   quase uma volta inteira depois não pode parecer dentro do holdoff, do repouso
   ou do silêncio do anterior. */
static void test_wrap_forget(void) {
    static const uint32_t OFF[3] = { 2000, 82000, 3000 };   /* perto do aperto / da soltura / da subida do T1 */
    static const char *const CONF[3] = { KEYCONF, KEYCONF, "f r h 0 100000 0 5000 2000000" };
    const uint32_t WRAP = 57266231u;
    for (int i = 0; i < 3; i++) {
        setup(CONF[i], 0);
        ev(HEV_T0_PRESS, 1000);    ev(HEV_T1_RISE, 1500);
        ev(HEV_T0_RELEASE, 80000); ev(HEV_T1_FALL, 80500);
        poll_at(90000);
        for (uint32_t us = 1000000; us < WRAP; us += 1000000) poll_at(us);
        uint32_t p = WRAP + OFF[i];
        ev(HEV_T0_PRESS, p); ev(HEV_T1_RISE, p + 500);
        poll_at(p + 1000);
        ev(HEV_T0_RELEASE, p + 50000); ev(HEV_T1_FALL, p + 50500);
        poll_at(p + 60000);
        CHECK("uma volta do contador depois: mede", ne == 2 && E[1].type == FT_SAMPLE && H.bounce == 0 && H.order == 0,
              "caso %d ne=%d bounce=%u order=%u", i, ne, H.bounce, H.order);
    }
}

/* Fila cheia: conta, não trava. */
static void test_queue(void) {
    setup(KEYCONF, 0);
    for (uint32_t i = 0; i < HOLD_Q + 3; i++) ev(HEV_T1_RISE, 1000 + i);
    CHECK("fila cheia contada", H.qovf == 3, "qovf=%u", H.qovf);
    hold_restart(&H);
    CHECK("restart esvazia as filas", H.qn[HEV_T1_RISE] == 0 && !H.pend, "-");
}

static void test_frame(void) {
    hold_ev_t e = { FT_SAMPLE, HOLD_F_RELEASE_NEG, 0x01020304u, 10, 20, 30, 40, 1000, 2000, 3000, -5 };
    uint8_t f[HOLD_FRAME_LEN];
    hold_frame(f, 7, &e);
    uint32_t v; int32_t r;
    memcpy(&v, f + 4, 4);  int ok1 = v == 0x01020304u;
    memcpy(&v, f + 8, 4);  int ok2 = v == 10;
    memcpy(&v, f + 20, 4); int ok3 = v == 40;
    memcpy(&v, f + 24, 4); int ok4 = v == 1000;
    memcpy(&r, f + 36, 4); int ok5 = r == -5;
    CHECK("frame de duração", f[0] == FT_SAMPLE && f[1] == HOLD_MODE && f[2] == HOLD_F_RELEASE_NEG && f[3] == 7 &&
          ok1 && ok2 && ok3 && ok4 && ok5, "-");
}

int main(void) {
    test_conf();
    test_basic();
    test_negative_and_order();
    test_bounce();
    test_timeouts();
    test_order_stray();
    test_rest();
    test_dropped();
    test_wrap_forget();
    test_queue();
    test_frame();
    printf("%s %d passed, %d failed\n", fail ? "FAIL" : "ok", pass, fail);
    return fail ? 1 : 0;
}
