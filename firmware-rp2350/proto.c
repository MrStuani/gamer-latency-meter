/*
 * medidor-rp2350 — protocolo v2: COBS + CRC16 (ver proto.h).
 */
#include <string.h>
#include "proto.h"

uint16_t proto_crc16(const uint8_t *p, size_t n) {
    uint16_t crc = 0xFFFF;
    while (n--) {
        crc ^= (uint16_t)(*p++) << 8;
        for (int i = 0; i < 8; i++) crc = (crc & 0x8000) ? (uint16_t)((crc << 1) ^ 0x1021) : (uint16_t)(crc << 1);
    }
    return crc;
}

size_t cobs_encode(const uint8_t *in, size_t n, uint8_t *out) {
    size_t r = 1, code_i = 0;
    uint8_t code = 1;
    for (size_t i = 0; i < n; i++) {
        if (in[i] == 0) {
            out[code_i] = code; code = 1; code_i = r++;
        } else {
            out[r++] = in[i];
            if (++code == 0xFF && i + 1 < n) { out[code_i] = code; code = 1; code_i = r++; }
        }
    }
    out[code_i] = code;
    return r;
}

int cobs_decode(const uint8_t *in, size_t n, uint8_t *out, size_t cap) {
    size_t i = 0, o = 0;
    while (i < n) {
        uint8_t code = in[i++];
        if (code == 0) return -1;
        for (uint8_t j = 1; j < code; j++) {
            if (i >= n || in[i] == 0 || o >= cap) return -1;
            out[o++] = in[i++];
        }
        if (code != 0xFF && i < n) {
            if (o >= cap) return -1;
            out[o++] = 0;
        }
    }
    return (int)o;
}

size_t proto_pack(uint8_t kind, const void *payload, size_t len, uint8_t *out) {
    if (len > PROTO_MAX_PAYLOAD) return 0;
    uint8_t raw[PROTO_MAX_PAYLOAD + 6];
    raw[0] = PROTO_VERSION; raw[1] = kind;
    raw[2] = (uint8_t)len;  raw[3] = (uint8_t)(len >> 8);
    memcpy(raw + 4, payload, len);
    uint16_t crc = proto_crc16(raw, len + 4);
    raw[len + 4] = (uint8_t)crc; raw[len + 5] = (uint8_t)(crc >> 8);
    size_t n = cobs_encode(raw, len + 6, out);
    out[n++] = 0;
    return n;
}

int proto_unpack(const uint8_t *enc, size_t n, uint8_t *kind, uint8_t *payload, size_t cap) {
    uint8_t raw[PROTO_MAX_PAYLOAD + 6];
    int m = cobs_decode(enc, n, raw, sizeof raw);
    if (m < 6 || raw[0] != PROTO_VERSION) return -1;
    size_t len = (size_t)raw[2] | ((size_t)raw[3] << 8);
    if ((size_t)m != len + 6 || len > cap) return -1;
    uint16_t crc = (uint16_t)(raw[len + 4] | (raw[len + 5] << 8));
    if (crc != proto_crc16(raw, len + 4)) return -1;
    *kind = raw[1];
    memcpy(payload, raw + 4, len);
    return (int)len;
}
