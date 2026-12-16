/* Medidor de Latência — testes do protocolo v2 (COBS + CRC16) do RP2350.
 *
 * Compila no PC com gcc, sem o pico-sdk: proto.c é puro. Os mesmos vetores
 * estão em tests/app.smoke.mjs, para o parser do app (parser.js) e o
 * firmware concordarem byte a byte.
 * Rodar com:  node tests/proto.test.mjs
 */

#include <stdio.h>
#include <string.h>
#include "proto.h"

static int pass = 0, fail = 0;

#define CHECK(name, cond, ...)                                   \
    do {                                                         \
        if (cond) pass++;                                        \
        else { fail++; printf("FAIL %s\n      ", name);          \
               printf(__VA_ARGS__); printf("\n"); }              \
    } while (0)

static void hex(const uint8_t *p, size_t n) {
    for (size_t i = 0; i < n; i++) printf("%02X ", p[i]);
}

static void cobs_vec(const char *name, const uint8_t *in, size_t n, const uint8_t *want, size_t wn) {
    uint8_t out[300], back[300];
    size_t m = cobs_encode(in, n, out);
    int ok = m == wn && !memcmp(out, want, wn);
    if (!ok) { printf("FAIL %s\n      got ", name); hex(out, m); printf("\n"); fail++; }
    else pass++;
    int d = cobs_decode(out, m, back, sizeof back);
    CHECK(name, d == (int)n && !memcmp(back, in, n), "decode=%d", d);
}

static void test_crc(void) {
    const uint8_t s[] = "123456789";
    CHECK("CRC16-CCITT-FALSE(\"123456789\")", proto_crc16(s, 9) == 0x29B1, "0x%04X", proto_crc16(s, 9));
    CHECK("CRC16 de nada", proto_crc16(s, 0) == 0xFFFF, "0x%04X", proto_crc16(s, 0));
}

static void test_cobs(void) {
    cobs_vec("COBS 00", (const uint8_t[]){ 0x00 }, 1, (const uint8_t[]){ 0x01, 0x01 }, 2);
    cobs_vec("COBS 00 00", (const uint8_t[]){ 0x00, 0x00 }, 2, (const uint8_t[]){ 0x01, 0x01, 0x01 }, 3);
    cobs_vec("COBS 11 22 00 33", (const uint8_t[]){ 0x11, 0x22, 0x00, 0x33 }, 4,
             (const uint8_t[]){ 0x03, 0x11, 0x22, 0x02, 0x33 }, 5);
    cobs_vec("COBS 11 22 33 44", (const uint8_t[]){ 0x11, 0x22, 0x33, 0x44 }, 4,
             (const uint8_t[]){ 0x05, 0x11, 0x22, 0x33, 0x44 }, 5);
    cobs_vec("COBS 11 00 00 00", (const uint8_t[]){ 0x11, 0x00, 0x00, 0x00 }, 4,
             (const uint8_t[]){ 0x02, 0x11, 0x01, 0x01, 0x01 }, 5);

    uint8_t in[254], want[255];
    for (int i = 0; i < 254; i++) { in[i] = (uint8_t)(i + 1); want[i + 1] = (uint8_t)(i + 1); }
    want[0] = 0xFF;
    cobs_vec("COBS 01..FE (254 bytes)", in, 254, want, 255);

    uint8_t bad[] = { 0x05, 0x11, 0x22 };                        /* bloco promete 4 bytes, so tem 2 */
    uint8_t out[16];
    CHECK("COBS truncado e invalido", cobs_decode(bad, sizeof bad, out, sizeof out) < 0, "-");
    uint8_t zero[] = { 0x02, 0x00, 0x11 };
    CHECK("COBS com 0x00 dentro e invalido", cobs_decode(zero, sizeof zero, out, sizeof out) < 0, "-");
}

static void test_pack(void) {
    uint8_t frame[PROTO_FRAME_LEN] = { 0, 1, 0, 0, 7, 0, 0, 0 };  /* seq 7, resto zero */
    uint8_t pkt[PROTO_MAX_PACKET], pl[PROTO_MAX_PAYLOAD], kind = 0;
    size_t n = proto_pack(PROTO_KIND_FRAME, frame, sizeof frame, pkt);

    int zeros = 0;
    for (size_t i = 0; i < n; i++) zeros += pkt[i] == 0;
    CHECK("pacote termina em 0x00 e nao tem outro", n > 0 && pkt[n - 1] == 0 && zeros == 1, "n=%u zeros=%d",
          (unsigned)n, zeros);
    int len = proto_unpack(pkt, n - 1, &kind, pl, sizeof pl);
    CHECK("pack -> unpack (frame)", len == PROTO_FRAME_LEN && kind == PROTO_KIND_FRAME &&
          !memcmp(pl, frame, sizeof frame), "len=%d kind=%u", len, kind);

    /* pacote de referencia, conferido tambem pelo app.smoke.mjs */
    const char *t = "#ACK START";
    n = proto_pack(PROTO_KIND_TEXT, t, strlen(t), pkt);
    printf("vetor #ACK START: "); hex(pkt, n); printf("\n");
    len = proto_unpack(pkt, n - 1, &kind, pl, sizeof pl);
    CHECK("pack -> unpack (texto)", len == (int)strlen(t) && kind == PROTO_KIND_TEXT && !memcmp(pl, t, strlen(t)),
          "len=%d", len);

    /* qualquer byte perdido ou trocado invalida o pacote */
    int caught = 0, total = 0;
    for (size_t drop = 0; drop + 1 < n; drop++) {
        uint8_t cut[PROTO_MAX_PACKET];
        memcpy(cut, pkt, drop); memcpy(cut + drop, pkt + drop + 1, n - 1 - drop - 1);
        total++; caught += proto_unpack(cut, n - 2, &kind, pl, sizeof pl) < 0;
    }
    CHECK("byte perdido sempre detectado", caught == total, "%d de %d", caught, total);
    caught = total = 0;
    for (size_t i = 0; i + 1 < n; i++) {
        for (int bit = 0; bit < 8; bit++) {
            uint8_t flip[PROTO_MAX_PACKET];
            memcpy(flip, pkt, n);
            flip[i] ^= (uint8_t)(1u << bit);
            total++; caught += proto_unpack(flip, n - 1, &kind, pl, sizeof pl) < 0;
        }
    }
    CHECK("bit trocado sempre detectado", caught == total, "%d de %d", caught, total);

    uint8_t big[PROTO_MAX_PAYLOAD + 1] = { 0 };
    CHECK("payload grande demais e recusado", proto_pack(PROTO_KIND_TEXT, big, sizeof big, pkt) == 0, "-");
    n = proto_pack(PROTO_KIND_TEXT, big, PROTO_MAX_PAYLOAD, pkt);
    CHECK("payload maximo cabe no pacote", n > 0 && n <= PROTO_MAX_PACKET, "n=%u", (unsigned)n);
}

int main(void) {
    test_crc();
    test_cobs();
    test_pack();
    printf("%s %d passed, %d failed\n", fail ? "FAIL" : "ok", pass, fail);
    return fail ? 1 : 0;
}
