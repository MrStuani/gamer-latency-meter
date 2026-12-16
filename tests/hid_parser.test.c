/* Medidor de Latência — testes do parser de HID Report Descriptor do CH32.
 *
 * Compila no PC com gcc, sem os headers da WCH: o parser é puro.
 * Rodar com:  node tests/hid_parser.test.mjs
 */

#include <stdio.h>
#include <string.h>
#include "hid_report_parser.h"

static int pass = 0, fail = 0;

#define CHECK(name, cond, ...)                                   \
    do {                                                         \
        if (cond) pass++;                                        \
        else { fail++; printf("FAIL %s\n      ", name);          \
               printf(__VA_ARGS__); printf("\n"); }              \
    } while (0)

static void dump(const char *tag, const hid_mouse_layout_t *l)
{
    printf("%s: id=%u btn{valid=%u off=%u count=%u} X{off=%u size=%u signed=%u} "
           "Y{off=%u size=%u signed=%u} valid=%u\n",
           tag, l->report_id, l->btn.valid, l->btn.bit_off, l->btn.count,
           l->x.bit_off, l->x.bit_size, l->x.is_signed,
           l->y.bit_off, l->y.bit_size, l->y.is_signed, l->valid);
}

/* Confere id, botões, X e Y de uma vez e mostra o layout inteiro se falhar. */
static void expect_layout(const char *name, const uint8_t *d, uint16_t n,
                          uint8_t id, uint16_t btn, uint16_t x, uint16_t y,
                          uint8_t size, uint8_t is_signed)
{
    hid_mouse_layout_t l;
    uint8_t r = HID_ParseMouseLayout(d, n, &l);
    int good = (r == HID_PARSE_OK) && l.valid && l.report_id == id &&
               l.btn.valid && l.btn.bit_off == btn &&
               l.x.bit_off == x && l.y.bit_off == y &&
               l.x.bit_size == size && l.y.bit_size == size &&
               l.x.is_signed == is_signed && l.y.is_signed == is_signed;
    char want[160];
    snprintf(want, sizeof want, "esperado id=%u btn@%u X@%u Y@%u size=%u signed=%u",
             id, btn, x, y, size, is_signed);
    CHECK(name, good, "%s", want);
    if (!good) dump("      obtido", &l);
}

/* ---------------------------------------------------------------- */
/* Mouse boot-compatível sem Report ID: 3 botões + 5 de padding, X, Y, roda. */
static const uint8_t MOUSE_SIMPLE[] = {
    0x05, 0x01, 0x09, 0x02, 0xA1, 0x01,             /* Generic Desktop / Mouse / Application */
    0x09, 0x01, 0xA1, 0x00,                         /* Pointer / Physical */
    0x05, 0x09, 0x19, 0x01, 0x29, 0x03,             /* Buttons 1..3 */
    0x15, 0x00, 0x25, 0x01, 0x95, 0x03, 0x75, 0x01, 0x81, 0x02,
    0x95, 0x01, 0x75, 0x05, 0x81, 0x03,             /* padding */
    0x05, 0x01, 0x09, 0x30, 0x09, 0x31, 0x09, 0x38, /* X, Y, Wheel */
    0x15, 0x81, 0x25, 0x7F, 0x75, 0x08, 0x95, 0x03, 0x81, 0x06,
    0xC0, 0xC0
};

/* O mesmo mouse com um único Report ID (1). */
static const uint8_t MOUSE_ID1[] = {
    0x05, 0x01, 0x09, 0x02, 0xA1, 0x01, 0x85, 0x01,
    0x09, 0x01, 0xA1, 0x00,
    0x05, 0x09, 0x19, 0x01, 0x29, 0x03,
    0x15, 0x00, 0x25, 0x01, 0x95, 0x03, 0x75, 0x01, 0x81, 0x02,
    0x95, 0x01, 0x75, 0x05, 0x81, 0x03,
    0x05, 0x01, 0x09, 0x30, 0x09, 0x31, 0x09, 0x38,
    0x15, 0x81, 0x25, 0x7F, 0x75, 0x08, 0x95, 0x03, 0x81, 0x06,
    0xC0, 0xC0
};

int main(void)
{
    expect_layout("mouse simples", MOUSE_SIMPLE, sizeof MOUSE_SIMPLE, 0, 0, 8, 16, 8, 1);
    expect_layout("mouse com ID unico", MOUSE_ID1, sizeof MOUSE_ID1, 1, 8, 16, 24, 8, 1);

    printf("%s%d passed, %d failed\n", fail ? "FALHOU " : "ok ", pass, fail);
    return fail ? 1 : 0;
}
