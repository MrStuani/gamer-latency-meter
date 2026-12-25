/* Medidor de Latência — F3: pacote de detalhes do CH32 e a ligação com as
 * amostras no medidor.
 *
 * Compila no PC com gcc: o empacotador é o do CH32 (detail_pkt.c) e o
 * receptor é o do Pico (detail.c), então os dois lados não podem divergir.
 * Rodar com:  node tests/detail.test.mjs
 */

#include <stdio.h>
#include <string.h>
#include "detail_pkt.h"
#include "detail.h"
#include "proto.h"

static int pass = 0, fail = 0;

#define CHECK(name, cond, ...)                                   \
    do {                                                         \
        if (cond) pass++;                                        \
        else { fail++; printf("FAIL %s\n      ", name);          \
               printf(__VA_ARGS__); printf("\n"); }              \
    } while (0)

/* ---------- detalhes emitidos ---------- */
typedef struct { uint32_t seq; det_pkt_t p; } got_t;
static got_t G[64];
static int ng;
static void cap(uint32_t seq, const det_pkt_t *p) { if (ng < 64) G[ng] = (got_t){ seq, *p }; ng++; }

static det_t D;
static uint8_t ch_seq, ch_clk, ch_mot;

/* O CH32 manda um report: monta o pacote e entrega byte a byte no instante t. */
static void report(uint32_t t, int dx, int dy, uint8_t btn, uint8_t flags) {
    uint8_t b[DETAIL_PKT_LEN];
    if (flags & DETAIL_F_CLICK)  ch_clk++;
    if (flags & DETAIL_F_MOTION) ch_mot++;
    detail_pack(b, ch_seq++, t, dx, dy, btn, flags, ch_clk, ch_mot);
    for (unsigned i = 0; i < DETAIL_PKT_LEN; i++) det_byte(&D, b[i], t);
}

static void fresh(uint8_t axis) {
    memset(G, 0, sizeof G); ng = 0;
    det_init(&D, cap);
    det_reset(&D, axis);
    ch_seq = 7; ch_clk = 200; ch_mot = 50;     /* contadores do CH32 vêm de antes do START */
}

static void test_packet(void) {
    uint8_t b[16];
    const uint8_t chk[] = "123456789";
    CHECK("CRC do CH32 = CCITT-FALSE (0x29B1)", detail_crc16(chk, 9) == 0x29B1, "%04X", detail_crc16(chk, 9));
    CHECK("CRC do CH32 = CRC do Pico", detail_crc16(chk, 9) == proto_crc16(chk, 9), "-");

    detail_pack(b, 9, 0x01020304u, -5, 40000, 0x103, DETAIL_F_MOTION | DETAIL_F_GUESSED, 3, 4);
    det_pkt_t p;
    CHECK("pacote válido", det_parse(b, &p), "-");
    CHECK("campos", p.seq == 9 && p.us == 0x01020304u && p.dx == -5 && p.dy == 32767 && p.buttons == 0x03 &&
          p.flags == (DET_F_MOTION | DET_F_GUESSED) && p.cnt_click == 3 && p.cnt_motion == 4,
          "seq=%u us=%u dx=%d dy=%d b=%u f=%u c=%u m=%u", p.seq, p.us, p.dx, p.dy, p.buttons, p.flags, p.cnt_click, p.cnt_motion);
    detail_pack(b, 1, 0, -70000, 0, 0, 0, 0, 0);
    det_parse(b, &p);
    CHECK("dx satura em -32768", p.dx == -32768, "%d", p.dx);
    b[7] ^= 1;
    CHECK("CRC ruim", !det_parse(b, &p), "-");
    CHECK("constantes iguais nos dois lados", DET_PKT_LEN == DETAIL_PKT_LEN && DET_SYNC == DETAIL_SYNC &&
          DET_F_CLICK == DETAIL_F_CLICK && DET_F_MOTION == DETAIL_F_MOTION && DET_F_GUESSED == DETAIL_F_GUESSED, "-");
}

/* Clique: borda T1 em t, a amostra sai junto, o pacote chega ~55 us depois. */
static void test_click(void) {
    fresh(DET_F_CLICK);
    uint32_t t = 1000000;
    for (uint32_t k = 0; k < 5; k++, t += 200000) {
        report(t - 2000, 0, 0, 0, 0);                       /* report sem borda: ignorado */
        uint32_t e = det_edge(&D, t);
        det_sample(&D, 100 + k, e, t);
        report(t + 55, 0, 0, 1u << k, DETAIL_F_CLICK);
        det_poll(&D, t + 100);
    }
    CHECK("5 detalhes", ng == 5 && D.ok == 5 && D.lost == 0, "ng=%d ok=%u lost=%u", ng, D.ok, D.lost);
    int good = 1;
    for (int k = 0; k < 5 && k < ng; k++) good &= G[k].seq == 100u + (uint32_t)k && G[k].p.buttons == (1u << k);
    CHECK("cada amostra com o seu pacote", good, "-");
}

/* Movimento a 8 kHz: uma borda a cada 125 us, amostra só em algumas. Pacotes
   perdidos no meio não desalinham os seguintes. */
static void test_motion_losses(void) {
    fresh(DET_F_MOTION);
    uint32_t t = 5000000;
    uint32_t want_seq[16]; int nwant = 0;
    for (int k = 0; k < 400; k++, t += 125) {
        uint32_t e = det_edge(&D, t);
        bool sample = (k % 50) == 10;
        if (sample) { det_sample(&D, 1000 + k, e, t); want_seq[nwant++] = 1000 + k; }
        bool drop = (k >= 70 && k < 100);                   /* 30 pacotes perdidos no fio, entre amostras */
        if (drop) { ch_mot++; ch_seq++; }                   /* o CH32 contou e numerou mesmo assim */
        else report(t + 55, k, -k, 0, DETAIL_F_MOTION);
        det_poll(&D, t + 60);
    }
    det_poll(&D, t + DET_WAIT_US + 1);
    CHECK("8 amostras com detalhe", ng == nwant && D.ok == (uint32_t)nwant && D.lost == 0,
          "ng=%d want=%d ok=%u lost=%u", ng, nwant, D.ok, D.lost);
    int good = 1;
    for (int i = 0; i < ng && i < nwant; i++) good &= G[i].seq == want_seq[i] && G[i].p.dx == (int16_t)(want_seq[i] - 1000);
    CHECK("dx é o do report da borda da amostra", good, "-");
    CHECK("buraco no seq do CH32 contado", D.gap == 30, "gap=%u", D.gap);
}

/* A amostra cujo pacote se perdeu vira 'lost'; as outras seguem certas. */
static void test_lost(void) {
    fresh(DET_F_CLICK);
    uint32_t t = 100000;
    uint32_t e = det_edge(&D, t); det_sample(&D, 1, e, t); report(t + 55, 0, 0, 1, DETAIL_F_CLICK);
    t += 200000;
    e = det_edge(&D, t); det_sample(&D, 2, e, t); ch_clk++; ch_seq++;   /* pacote perdido */
    det_poll(&D, t + DET_WAIT_US + 1);
    t += 200000;
    e = det_edge(&D, t); det_sample(&D, 3, e, t); report(t + 55, 0, 0, 4, DETAIL_F_CLICK);
    CHECK("1 perdido, 2 ok", D.ok == 2 && D.lost == 1 && ng == 2 && G[1].seq == 3 && G[1].p.buttons == 4,
          "ok=%u lost=%u ng=%d", D.ok, D.lost, ng);
}

/* Sem o fio da UART: nada chega, e nada conta como perdido. */
static void test_no_uart(void) {
    fresh(DET_F_CLICK);
    for (uint32_t k = 0; k < 5; k++) {
        uint32_t t = 100000 + k * 200000;
        uint32_t e = det_edge(&D, t); det_sample(&D, k, e, t);
        det_poll(&D, t + DET_WAIT_US + 1);
    }
    CHECK("sem UART: lost = 0", D.lost == 0 && D.ok == 0 && !D.seen, "lost=%u", D.lost);
}

/* O primeiro pacote longe da borda não fixa o offset (não dá para saber de
   qual borda ele é); o seguinte, perto, fixa. */
static void test_sync_window(void) {
    fresh(DET_F_CLICK);
    uint32_t t = 100000;
    uint32_t e = det_edge(&D, t); det_sample(&D, 1, e, t);
    report(t + DET_SYNC_MAX_US + 100, 0, 0, 1, DETAIL_F_CLICK);    /* atrasado demais */
    CHECK("fora da janela: não liga", ng == 0 && !D.synced, "ng=%d", ng);
    det_poll(&D, t + DET_WAIT_US + 1);
    t += 200000;
    e = det_edge(&D, t); det_sample(&D, 2, e, t); report(t + 55, 0, 0, 2, DETAIL_F_CLICK);
    CHECK("na janela: liga", ng == 1 && G[0].seq == 2 && D.synced, "ng=%d", ng);
}

/* Um pacote que aponta para uma borda que ainda não aconteceu = offset
   errado: desfaz a sincronia em vez de ligar a amostra errada. */
static void test_desync(void) {
    fresh(DET_F_CLICK);
    uint32_t t = 100000;
    uint32_t e = det_edge(&D, t); det_sample(&D, 1, e, t); report(t + 55, 0, 0, 1, DETAIL_F_CLICK);
    t += 200000;
    ch_clk += 3;                                         /* CH32 viu 3 bordas que o Pico não viu */
    e = det_edge(&D, t); det_sample(&D, 2, e, t); report(t + 55, 0, 0, 2, DETAIL_F_CLICK);
    CHECK("borda do futuro: não liga, dessincroniza", ng == 1 && !D.synced, "ng=%d synced=%d", ng, D.synced);
}

/* Contadores que discordam para trás: uma borda T1 a mais no Pico (ruído), ou o
   CH32 reiniciado. Depois de dois pacotes seguidos fora, a sincronia se refaz. */
static void test_resync_behind(void) {
    fresh(DET_F_CLICK);
    uint32_t t = 100000;
    uint32_t e = det_edge(&D, t); det_sample(&D, 1, e, t); report(t + 55, 0, 0, 1, DETAIL_F_CLICK);
    det_edge(&D, t + 50000);                             /* ruído: o CH32 não contou */
    for (uint32_t k = 2; k <= 6; k++) {
        t += 200000;
        e = det_edge(&D, t); det_sample(&D, k, e, t); report(t + 55, 0, 0, k, DETAIL_F_CLICK);
        det_poll(&D, t + DET_WAIT_US + 100);
    }
    CHECK("borda a mais: só a primeira amostra perde o detalhe", D.ok == 5 && D.lost == 1, "ok=%u lost=%u", D.ok, D.lost);
    int good = 1;
    for (int i = 0; i < ng; i++) good &= G[i].seq == G[i].p.buttons;
    CHECK("borda a mais: nenhum detalhe trocado", good, "-");

    fresh(DET_F_MOTION);                                 /* 8 kHz contínuo, todas viram amostra */
    t = 5000000;
    for (int k = 0; k < 40; k++, t += 125) {
        if (k == 10) det_edge(&D, t - 60);
        e = det_edge(&D, t); det_sample(&D, 1000 + k, e, t); report(t + 55, 1000 + k, 0, 0, DETAIL_F_MOTION);
        det_poll(&D, t + 60);
    }
    int wrong = 0;
    for (int i = 0; i < ng; i++) wrong += (int)G[i].seq != G[i].p.dx;
    CHECK("movimento: no máximo um detalhe trocado", wrong <= 1 && ng >= 38, "trocados=%d ng=%d", wrong, ng);
}

/* Ruído antes e um byte trocado: ressincroniza no próximo 0xA5. */
static void test_framing(void) {
    fresh(DET_F_CLICK);
    const uint8_t junk[] = { 0x00, 0xA5, 0x13, 0xFF, 0xA5 };
    for (unsigned i = 0; i < sizeof junk; i++) det_byte(&D, junk[i], 10);
    uint32_t t = 100000;
    uint32_t e = det_edge(&D, t); det_sample(&D, 1, e, t);
    report(t + 55, 0, 0, 1, DETAIL_F_CLICK);
    t += 200000;
    e = det_edge(&D, t); det_sample(&D, 2, e, t);
    report(t + 55, 0, 0, 2, DETAIL_F_CLICK);
    CHECK("depois do ruído, as duas amostras ligam", ng == 2 && G[0].seq == 1 && G[1].seq == 2, "ng=%d bad=%u", ng, D.bad);
    CHECK("ruído contado como pacote ruim", D.bad >= 1, "bad=%u", D.bad);
}

static void test_frame(void) {
    det_pkt_t p = { 1, 0xAABBCCDDu, -2, 300, 0x05, DET_F_MOTION, 0, 0 };
    uint8_t f[DET_FRAME_LEN];
    det_frame(f, 9, 0x01020304u, &p);
    CHECK("payload para o app", f[0] == 9 && f[1] == DET_F_MOTION && f[2] == 5 && f[3] == 0 &&
          f[4] == 4 && f[7] == 1 && f[8] == 0xFE && f[9] == 0xFF && f[10] == 0x2C && f[11] == 1 &&
          f[12] == 0xDD && f[15] == 0xAA, "-");
}

int main(void) {
    test_packet();
    test_click();
    test_motion_losses();
    test_lost();
    test_no_uart();
    test_sync_window();
    test_desync();
    test_resync_behind();
    test_framing();
    test_frame();
    printf("%s %d passed, %d failed\n", fail ? "FAIL" : "ok", pass, fail);
    return fail ? 1 : 0;
}
