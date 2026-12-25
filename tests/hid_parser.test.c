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

/* Mouse no ID 1 + controle de mídia (Consumer) no ID 2. O mouse é o report 1. */
static const uint8_t MOUSE_ID1_CONSUMER_ID2[] = {
    0x05, 0x01, 0x09, 0x02, 0xA1, 0x01, 0x85, 0x01,
    0x09, 0x01, 0xA1, 0x00,
    0x05, 0x09, 0x19, 0x01, 0x29, 0x03,
    0x15, 0x00, 0x25, 0x01, 0x95, 0x03, 0x75, 0x01, 0x81, 0x02,
    0x95, 0x01, 0x75, 0x05, 0x81, 0x03,
    0x05, 0x01, 0x09, 0x30, 0x09, 0x31, 0x09, 0x38,
    0x15, 0x81, 0x25, 0x7F, 0x75, 0x08, 0x95, 0x03, 0x81, 0x06,
    0xC0, 0xC0,
    0x05, 0x0C, 0x09, 0x01, 0xA1, 0x01, 0x85, 0x02,  /* Consumer Control, ID 2 */
    0x19, 0x00, 0x2A, 0x3C, 0x02, 0x15, 0x00, 0x26, 0x3C, 0x02,
    0x95, 0x01, 0x75, 0x10, 0x81, 0x00,
    0xC0
};

/* Teclado boot no ID 1 (com LEDs de saída) + mouse de 8 botões e X/Y de 16 bits no ID 2. */
static const uint8_t KEYB_ID1_MOUSE_ID2[] = {
    0x05, 0x01, 0x09, 0x06, 0xA1, 0x01, 0x85, 0x01,  /* Keyboard, ID 1 */
    0x05, 0x07, 0x19, 0xE0, 0x29, 0xE7, 0x15, 0x00, 0x25, 0x01,
    0x75, 0x01, 0x95, 0x08, 0x81, 0x02,              /* modifiers */
    0x95, 0x01, 0x75, 0x08, 0x81, 0x03,              /* reserved */
    0x95, 0x05, 0x75, 0x01, 0x05, 0x08, 0x19, 0x01, 0x29, 0x05, 0x91, 0x02, /* LEDs (Output) */
    0x95, 0x01, 0x75, 0x03, 0x91, 0x03,
    0x95, 0x06, 0x75, 0x08, 0x15, 0x00, 0x25, 0x65,
    0x05, 0x07, 0x19, 0x00, 0x29, 0x65, 0x81, 0x00,  /* 6 keys */
    0xC0,
    0x05, 0x01, 0x09, 0x02, 0xA1, 0x01, 0x85, 0x02,  /* Mouse, ID 2 */
    0x09, 0x01, 0xA1, 0x00,
    0x05, 0x09, 0x19, 0x01, 0x29, 0x08, 0x15, 0x00, 0x25, 0x01,
    0x95, 0x08, 0x75, 0x01, 0x81, 0x02,
    0x05, 0x01, 0x09, 0x30, 0x09, 0x31,
    0x16, 0x01, 0x80, 0x26, 0xFF, 0x7F, 0x75, 0x10, 0x95, 0x02, 0x81, 0x06,
    0xC0, 0xC0
};

/* 8 botões declarados ANTES da coleção física: o item Collection carrega
   Report Size 1 x Count 8 no estado global e não pode avançar o offset. */
static const uint8_t BUTTONS_BEFORE_COLLECTION[] = {
    0x05, 0x01, 0x09, 0x02, 0xA1, 0x01,
    0x05, 0x09, 0x19, 0x01, 0x29, 0x08, 0x15, 0x00, 0x25, 0x01,
    0x95, 0x08, 0x75, 0x01, 0x81, 0x02,
    0x05, 0x01, 0x09, 0x01, 0xA1, 0x00,              /* Collection (Physical) */
    0x09, 0x30, 0x09, 0x31, 0x15, 0x81, 0x25, 0x7F,
    0x75, 0x08, 0x95, 0x02, 0x81, 0x06,
    0xC0,                                            /* End Collection */
    0xC0
};

/* Output e Feature no meio do report de entrada: não fazem parte dele. */
static const uint8_t OUTPUT_FEATURE_BETWEEN[] = {
    0x05, 0x01, 0x09, 0x02, 0xA1, 0x01,
    0x05, 0x09, 0x19, 0x01, 0x29, 0x08, 0x15, 0x00, 0x25, 0x01,
    0x95, 0x08, 0x75, 0x01, 0x81, 0x02,
    0x06, 0x00, 0xFF, 0x09, 0x01, 0x75, 0x08, 0x95, 0x04, 0xB1, 0x02, /* Feature, 32 bits */
    0x09, 0x02, 0x75, 0x08, 0x95, 0x02, 0x91, 0x02,                   /* Output, 16 bits */
    0x05, 0x01, 0x09, 0x30, 0x09, 0x31, 0x15, 0x81, 0x25, 0x7F,
    0x75, 0x08, 0x95, 0x02, 0x81, 0x06,
    0xC0
};

/* X no report 1, Y no report 2: nenhum report tem os dois, então falha. */
static const uint8_t X_AND_Y_SPLIT[] = {
    0x05, 0x01, 0x09, 0x02, 0xA1, 0x01,
    0x85, 0x01, 0x09, 0x30, 0x15, 0x81, 0x25, 0x7F, 0x75, 0x08, 0x95, 0x01, 0x81, 0x06,
    0x85, 0x02, 0x09, 0x31, 0x75, 0x08, 0x95, 0x01, 0x81, 0x06,
    0xC0
};

/* Teclado sozinho: não há X/Y. */
static const uint8_t KEYB_ONLY[] = {
    0x05, 0x01, 0x09, 0x06, 0xA1, 0x01,
    0x05, 0x07, 0x19, 0xE0, 0x29, 0xE7, 0x15, 0x00, 0x25, 0x01,
    0x75, 0x01, 0x95, 0x08, 0x81, 0x02,
    0xC0
};

/* X/Y sem sinal (Logical Minimum 0) e botões depois dos eixos. */
static const uint8_t UNSIGNED_AXES_BUTTONS_LAST[] = {
    0x05, 0x01, 0x09, 0x02, 0xA1, 0x01,
    0x09, 0x30, 0x09, 0x31, 0x15, 0x00, 0x26, 0xFF, 0x00, 0x75, 0x08, 0x95, 0x02, 0x81, 0x02,
    0x05, 0x09, 0x19, 0x01, 0x29, 0x05, 0x15, 0x00, 0x25, 0x01, 0x95, 0x05, 0x75, 0x01, 0x81, 0x02,
    0xC0
};

/* C4.1: X e Y declarados por Usage Minimum / Usage Maximum (0x30..0x31). */
static const uint8_t XY_USAGE_MINMAX[] = {
    0x05, 0x01, 0x09, 0x02, 0xA1, 0x01, 0x09, 0x01, 0xA1, 0x00,
    0x05, 0x09, 0x19, 0x01, 0x29, 0x03, 0x15, 0x00, 0x25, 0x01, 0x95, 0x03, 0x75, 0x01, 0x81, 0x02,
    0x95, 0x01, 0x75, 0x05, 0x81, 0x03,
    0x05, 0x01, 0x19, 0x30, 0x29, 0x31,             /* Usage Min X, Usage Max Y */
    0x15, 0x81, 0x25, 0x7F, 0x75, 0x08, 0x95, 0x02, 0x81, 0x06,
    0xC0, 0xC0
};

/* C4.2: Push guarda o estado global dos eixos; um campo de fabricante muda a
   página e o tamanho; Pop devolve o estado e X/Y usam o restaurado. */
static const uint8_t PUSH_POP[] = {
    0x05, 0x01, 0x09, 0x02, 0xA1, 0x01, 0x09, 0x01, 0xA1, 0x00,
    0x05, 0x09, 0x19, 0x01, 0x29, 0x08, 0x15, 0x00, 0x25, 0x01, 0x95, 0x08, 0x75, 0x01, 0x81, 0x02,
    0x05, 0x01, 0x15, 0x81, 0x25, 0x7F, 0x75, 0x08, 0x95, 0x02,   /* estado dos eixos */
    0xA4,                                                         /* Push */
    0x06, 0x00, 0xFF, 0x15, 0x00, 0x26, 0xFF, 0x00, 0x75, 0x10, 0x95, 0x01,
    0x09, 0x01, 0x81, 0x02,                                       /* fabricante, 16 bits */
    0xB4,                                                         /* Pop */
    0x09, 0x30, 0x09, 0x31, 0x81, 0x06,                           /* X, Y com o estado restaurado */
    0xC0, 0xC0
};

/* Usage X/Y declarados antes da Usage Page: vale a página em vigor no Input. */
static const uint8_t USAGE_BEFORE_PAGE[] = {
    0x05, 0x01, 0x09, 0x02, 0xA1, 0x01, 0x09, 0x01, 0xA1, 0x00,
    0x05, 0x09, 0x19, 0x01, 0x29, 0x08, 0x15, 0x00, 0x25, 0x01, 0x95, 0x08, 0x75, 0x01, 0x81, 0x02,
    0x09, 0x30, 0x09, 0x31, 0x05, 0x01,
    0x15, 0x81, 0x25, 0x7F, 0x75, 0x08, 0x95, 0x02, 0x81, 0x06,
    0xC0, 0xC0
};

/* C4.3: usages de 32 bits com a página embutida (0x0001_0030 / 0x0001_0031)
   com a Usage Page global apontando para o fabricante. */
static const uint8_t EXTENDED_USAGES[] = {
    0x05, 0x01, 0x09, 0x02, 0xA1, 0x01, 0x09, 0x01, 0xA1, 0x00,
    0x05, 0x09, 0x19, 0x01, 0x29, 0x03, 0x15, 0x00, 0x25, 0x01, 0x95, 0x03, 0x75, 0x01, 0x81, 0x02,
    0x95, 0x01, 0x75, 0x05, 0x81, 0x03,
    0x06, 0x00, 0xFF,
    0x0B, 0x30, 0x00, 0x01, 0x00, 0x0B, 0x31, 0x00, 0x01, 0x00,
    0x15, 0x81, 0x25, 0x7F, 0x75, 0x08, 0x95, 0x02, 0x81, 0x06,
    0xC0, 0xC0
};

/* C4.4: o firmware lê até HID_RDESC_MAX bytes do descritor. Um mouse declarado
   depois de 275 bytes de Features de fabricante precisa caber. */
#ifndef HID_RDESC_MAX
#define HID_RDESC_MAX 256   /* o que o firmware lia até a C4 */
#endif
static uint16_t long_descriptor(uint8_t *out)
{
    static const uint8_t FEAT[] = { 0x06, 0x00, 0xFF, 0x09, 0x01, 0x75, 0x08, 0x95, 0x01, 0xB1, 0x02 };
    uint16_t n = 0;
    for (int k = 0; k < 25; k++) { memcpy(out + n, FEAT, sizeof FEAT); n += sizeof FEAT; }
    memcpy(out + n, MOUSE_SIMPLE, sizeof MOUSE_SIMPLE);
    return (uint16_t)(n + sizeof MOUSE_SIMPLE);
}

static void expect_fail(const char *name, const uint8_t *d, uint16_t n)
{
    hid_mouse_layout_t l;
    uint8_t r = HID_ParseMouseLayout(d, n, &l);
    CHECK(name, r == HID_PARSE_FAIL && !l.valid, "esperado falha, obtido r=%u", r);
    if (r != HID_PARSE_FAIL) dump("      obtido", &l);
}

/* ---------------------------------------------------------------- */
/* Configuration descriptors (só os pedaços que a busca lê). */
#define CFG_HDR(total, nintf)  0x09, 0x02, (total) & 0xFF, (total) >> 8, (nintf), 0x01, 0x00, 0xA0, 0x32
#define ITF(num, proto)        0x09, 0x04, (num), 0x00, 0x01, 0x03, 0x01, (proto), 0x00
#define HIDD(rlen)             0x09, 0x21, 0x11, 0x01, 0x00, 0x01, 0x22, (rlen) & 0xFF, (rlen) >> 8
#define EP_IN(addr, mps, ival) 0x07, 0x05, 0x80 | (addr), 0x03, (mps), 0x00, (ival)

/* Receptor: teclado na interface 0, mouse na 1. */
static const uint8_t CFG_KEYB_THEN_MOUSE[] = {
    CFG_HDR(59, 2),
    ITF(0, 1), HIDD(65), EP_IN(1, 8, 1),
    ITF(1, 2), HIDD(120), EP_IN(2, 16, 1),
};

/* Mouse sozinho. */
static const uint8_t CFG_MOUSE_ONLY[] = {
    CFG_HDR(34, 1),
    ITF(0, 2), HIDD(52), EP_IN(1, 8, 1),
};

/* Teclado sozinho: continua aceito (modo teclado). */
static const uint8_t CFG_KEYB_ONLY[] = {
    CFG_HDR(34, 1),
    ITF(0, 1), HIDD(65), EP_IN(1, 8, 10),
};

/* Mouse sem endpoint IN antes do teclado: o mouse não serve, fica o teclado. */
static const uint8_t CFG_MOUSE_NO_EP_THEN_KEYB[] = {
    CFG_HDR(52, 2),
    ITF(0, 2), HIDD(52),
    ITF(1, 1), HIDD(65), EP_IN(3, 8, 1),
};

/* Nenhuma interface HID boot (ex.: pendrive). */
static const uint8_t CFG_NO_HID[] = {
    CFG_HDR(23, 1),
    0x09, 0x04, 0x00, 0x00, 0x02, 0x08, 0x06, 0x50, 0x00,
    0x07, 0x05, 0x81, 0x02, 0x40, 0x00, 0x00,
};

static void expect_intf(const char *name, const uint8_t *d, uint16_t n, uint8_t type,
                        uint8_t num, uint16_t rlen, uint8_t ep, uint16_t mps, uint8_t ival)
{
    hid_intf_t it;
    uint8_t r = HID_FindBootInterface(d, n, &it);
    int good = (r == HID_PARSE_OK) && it.type == type && it.intf_num == num &&
               it.report_desc_len == rlen && it.ep_addr == ep && it.ep_size == mps &&
               it.ep_interval == ival;
    CHECK(name, good, "esperado type=%u intf=%u rlen=%u ep=%u mps=%u ival=%u; obtido r=%u type=%u "
          "intf=%u rlen=%u ep=%u mps=%u ival=%u", type, num, rlen, ep, mps, ival,
          r, it.type, it.intf_num, it.report_desc_len, it.ep_addr, it.ep_size, it.ep_interval);
}

int main(void)
{
    expect_layout("mouse simples", MOUSE_SIMPLE, sizeof MOUSE_SIMPLE, 0, 0, 8, 16, 8, 1);
    expect_layout("mouse com ID unico", MOUSE_ID1, sizeof MOUSE_ID1, 1, 8, 16, 24, 8, 1);
    expect_layout("mouse ID 1 + consumer ID 2", MOUSE_ID1_CONSUMER_ID2, sizeof MOUSE_ID1_CONSUMER_ID2,
                  1, 8, 16, 24, 8, 1);
    expect_layout("teclado ID 1 + mouse ID 2", KEYB_ID1_MOUSE_ID2, sizeof KEYB_ID1_MOUSE_ID2,
                  2, 8, 16, 32, 16, 1);
    expect_layout("Collection nao avanca o offset", BUTTONS_BEFORE_COLLECTION, sizeof BUTTONS_BEFORE_COLLECTION,
                  0, 0, 8, 16, 8, 1);
    expect_layout("Output/Feature nao avancam o offset", OUTPUT_FEATURE_BETWEEN, sizeof OUTPUT_FEATURE_BETWEEN,
                  0, 0, 8, 16, 8, 1);
    expect_layout("eixos sem sinal, botoes depois", UNSIGNED_AXES_BUTTONS_LAST, sizeof UNSIGNED_AXES_BUTTONS_LAST,
                  0, 16, 0, 8, 8, 0);
    expect_fail("X e Y em reports diferentes", X_AND_Y_SPLIT, sizeof X_AND_Y_SPLIT);
    expect_fail("teclado sem X/Y", KEYB_ONLY, sizeof KEYB_ONLY);
    expect_fail("descritor cortado no meio", MOUSE_SIMPLE, 40);
    expect_fail("descritor vazio", MOUSE_SIMPLE, 0);
    /* O firmware le no maximo 256 bytes: um descritor longo chega cortado. O
       mouse declarado antes do corte continua valendo. */
    expect_layout("descritor cortado depois do mouse", MOUSE_ID1_CONSUMER_ID2, sizeof MOUSE_ID1_CONSUMER_ID2 - 5,
                  1, 8, 16, 24, 8, 1);


    /* C4: descritores válidos que o parser recusava */
    expect_layout("C4 X/Y por Usage Minimum/Maximum", XY_USAGE_MINMAX, sizeof XY_USAGE_MINMAX, 0, 0, 8, 16, 8, 1);
    expect_layout("C4 Push/Pop", PUSH_POP, sizeof PUSH_POP, 0, 0, 24, 32, 8, 1);
    expect_layout("Usage antes da Usage Page", USAGE_BEFORE_PAGE, sizeof USAGE_BEFORE_PAGE, 0, 0, 8, 16, 8, 1);
    expect_layout("C4 usages de 32 bits com pagina", EXTENDED_USAGES, sizeof EXTENDED_USAGES, 0, 0, 8, 16, 8, 1);
    {
        static uint8_t big[400];
        uint16_t n = long_descriptor(big);
        CHECK("C4 descritor longo tem o mouse depois do byte 256", n > 256, "n=%u", n);
        expect_layout("C4 mouse depois do byte 256", big, n < HID_RDESC_MAX ? n : HID_RDESC_MAX, 0, 0, 8, 16, 8, 1);
    }

    expect_intf("receptor: mouse preferido ao teclado", CFG_KEYB_THEN_MOUSE, sizeof CFG_KEYB_THEN_MOUSE,
                HID_INTF_MOUSE, 1, 120, 2, 16, 1);
    expect_intf("mouse sozinho", CFG_MOUSE_ONLY, sizeof CFG_MOUSE_ONLY, HID_INTF_MOUSE, 0, 52, 1, 8, 1);
    expect_intf("teclado sozinho", CFG_KEYB_ONLY, sizeof CFG_KEYB_ONLY, HID_INTF_KEYBOARD, 0, 65, 1, 8, 10);
    expect_intf("mouse sem EP IN, fica o teclado", CFG_MOUSE_NO_EP_THEN_KEYB, sizeof CFG_MOUSE_NO_EP_THEN_KEYB,
                HID_INTF_KEYBOARD, 1, 65, 3, 8, 1);
    {
        hid_intf_t it;
        CHECK("sem interface HID boot falha", HID_FindBootInterface(CFG_NO_HID, sizeof CFG_NO_HID, &it) == HID_PARSE_FAIL,
              "esperado falha");
        CHECK("config cortada falha", HID_FindBootInterface(CFG_MOUSE_ONLY, 25, &it) == HID_PARSE_FAIL,
              "esperado falha");
    }

    printf("%s%d passed, %d failed\n", fail ? "FALHOU " : "ok ", pass, fail);
    return fail ? 1 : 0;
}
