/* Medidor de Latência — testes da cadência de polling do CH32 (poll_sched.c).
 * Rodar com:  node tests/poll_sched.test.mjs
 */
#include <stdio.h>
#include "poll_sched.h"

static int pass, fail;
#define EQ(name, got, want) do { long g = (long)(got), w = (long)(want);        \
    if (g == w) pass++; else { fail++; printf("FAIL %s: %ld, esperado %ld\n", name, g, w); } } while (0)

int main(void) {
    /* como o xHCI: HS 2^(b-1) microframes, FS/LS ms arredondado para baixo */
    EQ("HS 1 = 125 us", poll_period_ticks(1, 1), 1);
    EQ("HS 2 = 250 us", poll_period_ticks(1, 2), 2);
    EQ("HS 4 = 1 ms",   poll_period_ticks(1, 4), 8);
    EQ("HS 16 cabe",    poll_period_ticks(1, 16), 32768);
    EQ("HS 200 limita", poll_period_ticks(1, 200), 32768);
    EQ("FS 1 = 1 ms",   poll_period_ticks(0, 1), 8);
    EQ("FS 2 = 2 ms",   poll_period_ticks(0, 2), 16);
    EQ("FS 3 -> 2 ms",  poll_period_ticks(0, 3), 16);
    EQ("FS 8 = 8 ms",   poll_period_ticks(0, 8), 64);
    EQ("LS 10 -> 8 ms", poll_period_ticks(0, 10), 64);
    EQ("FS 255 -> 128", poll_period_ticks(0, 255), 1024);
    EQ("HS 0 invalido", poll_period_ticks(1, 0), 1);
    EQ("FS 0 invalido", poll_period_ticks(0, 0), 8);

    /* C2: no modo 8k (POLL=8k) FS/LS continuam a 1 ms: a espera de um IN
       Low Speed (~116 us) nao cabe em 125 us. HS segue a 8 kHz. */
    EQ("8k HS = 125 us", poll_period_mode(0, 1, 4), 1);
    EQ("8k FS = 1 ms",   poll_period_mode(0, 0, 1), 8);
    EQ("8k LS 10 = 1 ms", poll_period_mode(0, 0, 10), 8);
    EQ("como PC HS 4",   poll_period_mode(1, 1, 4), 8);
    EQ("como PC FS 8",   poll_period_mode(1, 0, 8), 64);

    EQ("SOF 125", poll_sof_kind(125), SOF_KIND_MICROFRAME);
    EQ("SOF 124", poll_sof_kind(124), SOF_KIND_MICROFRAME);
    EQ("SOF 1000", poll_sof_kind(1000), SOF_KIND_FRAME);
    EQ("SOF 0", poll_sof_kind(0), SOF_KIND_NONE);
    EQ("SOF 250", poll_sof_kind(250), SOF_KIND_NONE);
    EQ("SOF 500", poll_sof_kind(500), SOF_KIND_NONE);

    EQ("fase certa", poll_phase_err(poll_cnt_at_sof()), 0);
    EQ("fase +5", poll_phase_err((uint16_t)(poll_cnt_at_sof() + 5)), 5);
    EQ("fase da a volta", poll_phase_err(1), 11);
    EQ("fase -60", poll_phase_err((uint16_t)(poll_cnt_at_sof() - 60)), -60);

    for (uint16_t p = 1; p <= 64; p = (uint16_t)(p * 2)) {
        poll_sched_t s; unsigned n = 0, errado = 0;
        poll_sched_reset(&s, p);
        for (unsigned t = 0; t < 6400; t++)
            if (poll_sched_due(&s)) { n++; if (t % p) errado++; }
        EQ("numero de polls", n, (6400 + p - 1) / p);
        EQ("polls so nos multiplos do periodo", errado, 0);
    }
    poll_sched_t z; poll_sched_reset(&z, 0); EQ("periodo 0 vira 1", z.period, 1);

    printf("%s %d passed, %d failed\n", fail ? "FAIL" : "ok", pass, fail);
    return fail != 0;
}
