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
    CHECK("eco do CONF", !strcmp(echo, "up f m 200000 100000 5000 5000"), "\"%s\"", echo);
    CHECK("CONF de 5 campos usa repouso e silencio padrao", c.rest_us == 5000 && c.quiet_us == 5000,
          "rest=%u quiet=%u", c.rest_us, c.quiet_us);

    CHECK("CONF de 7 campos", conf_parse("f r c 200000 100000 0 2000", &c) == CONF_OK &&
          c.rest_us == 0 && c.quiet_us == 2000, "rest=%u quiet=%u", c.rest_us, c.quiet_us);
    conf_echo(echo, sizeof echo, &c);
    CHECK("eco do CONF de 7 campos", !strcmp(echo, "f r c 200000 100000 0 2000"), "\"%s\"", echo);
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
    CHECK("eco do default", !strcmp(echo, "f r c 200000 100000 5000 5000"), "\"%s\"", echo);
}

static void test_pairing(void) {
    setup("f r c 200000 100000");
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
    pair_poll(&P, 1000 + 100000);
    CHECK("sem TIMEOUT no limite", nf == 3, "nf=%d", nf);
    pair_poll(&P, 1000 + 100001);
    CHECK("TIMEOUT", nf == 4 && F[3].type == FT_TIMEOUT && F[3].seq == 4 && P.to == 1,
          "nf=%d type=%u", nf, F[3].type);

    pair_stop(&P);
    CHECK("ticks_to_ns satura", ticks_to_ns(0xFFFFFFFFu, HZ) == 0xFFFFFFFFu, "-");
    CHECK("timeout maximo cabe no lat_ns",
          ticks_to_ns(US(CONF_TIMEOUT_MAX_US), HZ) == CONF_TIMEOUT_MAX_US * 1000u, "lat=%u",
          ticks_to_ns(US(CONF_TIMEOUT_MAX_US), HZ));
}

int main(void) {
    test_conf();
    test_pairing();
    printf("%s %d passed, %d failed\n", fail ? "FAIL" : "ok", pass, fail);
    return fail ? 1 : 0;
}
