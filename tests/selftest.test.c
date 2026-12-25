/* Medidor de Latência — testes do autoteste (F1) do medidor.
 *
 * Compila no PC com gcc, sem o pico-sdk: selftest.c e measure.c são puros.
 * Rodar com:  node tests/selftest.test.mjs
 */

#include <stdio.h>
#include <string.h>
#include "selftest.h"

static int pass = 0, fail = 0;

#define CHECK(name, cond, ...)                                   \
    do {                                                         \
        if (cond) pass++;                                        \
        else { fail++; printf("FAIL %s\n      ", name);          \
               printf(__VA_ARGS__); printf("\n"); }              \
    } while (0)

#define HZ2350 150000000u
#define HZ2040 125000000u

static void test_parse(void) {
    uint32_t n = 0, d = 0;
    CHECK("parse ok", selftest_parse("500 100", &n, &d) == ST_PARSE_OK && n == 500 && d == 100, "n=%u d=%u", n, d);
    CHECK("parse limites", selftest_parse("2000 10000", &n, &d) == ST_PARSE_OK, "%s", "-");
    CHECK("parse n=0", selftest_parse("0 100", &n, &d) == ST_PARSE_RANGE, "%s", "-");
    CHECK("parse n grande", selftest_parse("2001 100", &n, &d) == ST_PARSE_RANGE, "%s", "-");
    CHECK("parse atraso 0", selftest_parse("10 0", &n, &d) == ST_PARSE_RANGE, "%s", "-");
    CHECK("parse atraso grande", selftest_parse("10 10001", &n, &d) == ST_PARSE_RANGE, "%s", "-");
    CHECK("parse faltando", selftest_parse("10", &n, &d) == ST_PARSE_SYNTAX, "%s", "-");
    CHECK("parse lixo", selftest_parse("10 abc", &n, &d) == ST_PARSE_SYNTAX, "%s", "-");
    CHECK("parse sobra", selftest_parse("10 20 30", &n, &d) == ST_PARSE_SYNTAX, "%s", "-");
    CHECK("parse negativo", selftest_parse("-1 20", &n, &d) == ST_PARSE_SYNTAX, "%s", "-");
}

static void test_cycles(void) {
    CHECK("1 us a 150 MHz = 150 ciclos", selftest_cycles(1, HZ2350) == 150, "%u", selftest_cycles(1, HZ2350));
    CHECK("1 us a 125 MHz -> par (126)", selftest_cycles(1, HZ2040) == 126, "%u", selftest_cycles(1, HZ2040));
    CHECK("100 us a 150 MHz", selftest_cycles(100, HZ2350) == 15000, "%u", selftest_cycles(100, HZ2350));
    CHECK("10 ms a 150 MHz", selftest_cycles(10000, HZ2350) == 1500000, "%u", selftest_cycles(10000, HZ2350));
    CHECK("minimo 4", selftest_cycles(1, 1000000) == 4, "%u", selftest_cycles(1, 1000000));
    CHECK("contagem do PIO = ciclos - 2", selftest_pio_count(150) == 148, "%u", selftest_pio_count(150));
    CHECK("periodo", selftest_period_us(100) == 100 + ST_HOLD_US + ST_GAP_US, "%u", selftest_period_us(100));
}

/* A configuracao do teste precisa aceitar um par por periodo e nada mais. */
static void test_cfg(void) {
    cfg_t c;
    for (uint32_t d = ST_DELAY_MIN_US; d <= ST_DELAY_MAX_US; d = d * 10) {
        selftest_cfg(d, &c);
        char nm[48];
        snprintf(nm, sizeof nm, "cfg %u us", d);
        CHECK(nm, c.t0_rising && c.mode == 0 && c.t0pull == PULL_FLOAT, "rise=%d mode=%u", c.t0_rising, c.mode);
        CHECK(nm, c.timeout_us > d && c.timeout_us <= CONF_TIMEOUT_MAX_US && c.timeout_us >= CONF_TIMEOUT_MIN_US,
              "timeout=%u", c.timeout_us);
        /* holdoff: maior que o tempo alto, menor que o periodo */
        CHECK(nm, c.holdoff_us > d + ST_HOLD_US && c.holdoff_us < selftest_period_us(d), "holdoff=%u", c.holdoff_us);
        CHECK(nm, c.rest_us > 0 && c.rest_us < ST_GAP_US && c.quiet_us > 0 && c.quiet_us < ST_GAP_US,
              "rest=%u quiet=%u", c.rest_us, c.quiet_us);
        /* o eco tem que ser um CONF valido (o firmware o reaproveita) */
        char echo[80], line[90];
        cfg_t back;
        conf_echo(echo, sizeof echo, &c);
        snprintf(line, sizeof line, "%s", echo);
        CHECK(nm, conf_parse(line, &back) == CONF_OK, "eco=%s", echo);
    }
}

/* Gera n frames de amostra com dt contagens. */
static void feed(st_acc_t *a, uint32_t n, uint32_t dt) {
    uint32_t t0 = 0xFFFFF000u;                 /* atravessa a volta do contador */
    for (uint32_t i = 0; i < n; i++, t0 += 375000u) st_acc_frame(a, FT_SAMPLE, t0, t0 + dt);
}

static void test_verdict(void) {
    st_acc_t a;
    char b[240];
    uint32_t cy = selftest_cycles(100, HZ2350);            /* 15000 ciclos = 7500 contagens */

    st_acc_init(&a, 500, cy);
    feed(&a, 500, 7500);
    CHECK("tudo certo -> ok", st_verdict(&a, 0, false) == ST_PASS, "%d", st_verdict(&a, 0, false));
    st_report(&a, 0, false, HZ2350, b, sizeof b);
    CHECK("relatorio ok", strncmp(b, "#SELFTEST ok n=500/500 ", 23) == 0, "%s", b);
    CHECK("relatorio esperado/min/max em ns", strstr(b, "esperado_ns=100000 min_ns=100000 max_ns=100000") != NULL, "%s", b);

    st_acc_init(&a, 500, cy);
    feed(&a, 250, 7499); feed(&a, 250, 7501);              /* +-1 contagem: dentro */
    CHECK("+-1 contagem -> ok", st_verdict(&a, 0, false) == ST_PASS, "%d", st_verdict(&a, 0, false));

    st_acc_init(&a, 500, cy);
    feed(&a, 499, 7500); feed(&a, 1, 7502);
    CHECK("2 contagens -> desvio", st_verdict(&a, 0, false) == ST_DEVIATION, "%d", st_verdict(&a, 0, false));
    st_report(&a, 0, false, HZ2350, b, sizeof b);
    CHECK("relatorio desvio", strncmp(b, "#SELFTEST falhou motivo=desvio ", 31) == 0 && strstr(b, "fora=1") != NULL, "%s", b);
    CHECK("relatorio primeiro desvio", strstr(b, "primeiro_ns=100026") != NULL, "%s", b);

    st_acc_init(&a, 500, cy);
    CHECK("nada chegou -> sem T0", st_verdict(&a, 0, false) == ST_NO_T0, "%d", st_verdict(&a, 0, false));
    st_acc_init(&a, 500, cy);
    CHECK("so T1 solto -> sem T0", st_verdict(&a, 500, false) == ST_NO_T0, "%d", st_verdict(&a, 500, false));
    st_report(&a, 500, false, HZ2350, b, sizeof b);
    CHECK("relatorio sem_t0", strstr(b, "motivo=sem_t0") != NULL && strstr(b, "stray=500") != NULL, "%s", b);

    st_acc_init(&a, 500, cy);
    for (int i = 0; i < 500; i++) st_acc_frame(&a, FT_TIMEOUT, 0, 0);
    CHECK("so timeouts -> sem T1", st_verdict(&a, 0, false) == ST_NO_T1, "%d", st_verdict(&a, 0, false));

    st_acc_init(&a, 500, cy);
    feed(&a, 499, 7500);
    CHECK("faltou um -> perdas", st_verdict(&a, 0, false) == ST_LOSS, "%d", st_verdict(&a, 0, false));
    st_acc_init(&a, 500, cy);
    feed(&a, 500, 7500); st_acc_frame(&a, FT_TIMEOUT, 0, 0);
    CHECK("timeout a mais -> perdas", st_verdict(&a, 0, false) == ST_LOSS, "%d", st_verdict(&a, 0, false));
    st_acc_init(&a, 500, cy);
    feed(&a, 500, 7500);
    CHECK("T1 solto -> perdas", st_verdict(&a, 1, false) == ST_LOSS, "%d", st_verdict(&a, 1, false));
    CHECK("interrompido", st_verdict(&a, 0, true) == ST_ABORTED, "%d", st_verdict(&a, 0, true));
    st_report(&a, 0, true, HZ2350, b, sizeof b);
    CHECK("relatorio interrompido", strstr(b, "motivo=interrompido") != NULL, "%s", b);

    /* o pior caso de texto cabe no pacote (PROTO_MAX_PAYLOAD = 240) */
    st_acc_init(&a, ST_N_MAX, selftest_cycles(ST_DELAY_MAX_US, HZ2350));
    a.samples = a.timeouts = a.order = a.dropped = a.bad = 0xFFFFFFFFu;
    a.min = 0; a.max = a.first_bad = 0xFFFFFFFFu;
    size_t len = st_report(&a, 0xFFFFFFFFu, true, HZ2350, b, sizeof b);
    CHECK("pior caso cabe em 240", len < 240 && strlen(b) == len, "len=%zu", len);
}

int main(void) {
    test_parse();
    test_cycles();
    test_cfg();
    test_verdict();
    printf("%s %d passed, %d failed\n", fail ? "FAIL" : "ok", pass, fail);
    return fail ? 1 : 0;
}
