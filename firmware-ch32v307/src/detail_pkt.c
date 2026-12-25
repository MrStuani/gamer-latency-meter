/* detail_pkt — see detail_pkt.h */
#include "detail_pkt.h"

/* Nibble table: 16 entries, two lookups per byte. Small enough for the poll
   ISR, and the same CRC as the meter's protocol (firmware-rp2350/proto.c). */
static const uint16_t crc_nib[16] = {
    0x0000, 0x1021, 0x2042, 0x3063, 0x4084, 0x50A5, 0x60C6, 0x70E7,
    0x8108, 0x9129, 0xA14A, 0xB16B, 0xC18C, 0xD1AD, 0xE1CE, 0xF1EF
};

uint16_t detail_crc16(const uint8_t *p, uint32_t n)
{
    uint16_t c = 0xFFFF;
    while (n--)
    {
        c ^= (uint16_t)(*p++) << 8;
        c = (uint16_t)((c << 4) ^ crc_nib[c >> 12]);
        c = (uint16_t)((c << 4) ^ crc_nib[c >> 12]);
    }
    return c;
}

static int16_t sat16(int32_t v)
{
    return v > 32767 ? 32767 : v < -32768 ? -32768 : (int16_t)v;
}

void detail_pack(uint8_t out[DETAIL_PKT_LEN], uint8_t seq, uint32_t us,
                 int32_t dx, int32_t dy, uint32_t buttons, uint8_t flags,
                 uint8_t click_cnt, uint8_t motion_cnt)
{
    uint16_t x = (uint16_t)sat16(dx), y = (uint16_t)sat16(dy);
    out[0]  = DETAIL_SYNC;
    out[1]  = seq;
    out[2]  = (uint8_t)us;         out[3] = (uint8_t)(us >> 8);
    out[4]  = (uint8_t)(us >> 16); out[5] = (uint8_t)(us >> 24);
    out[6]  = (uint8_t)x;          out[7] = (uint8_t)(x >> 8);
    out[8]  = (uint8_t)y;          out[9] = (uint8_t)(y >> 8);
    out[10] = (uint8_t)buttons;
    out[11] = flags;
    out[12] = click_cnt;
    out[13] = motion_cnt;
    uint16_t c = detail_crc16(out, 14);
    out[14] = (uint8_t)c;
    out[15] = (uint8_t)(c >> 8);
}
