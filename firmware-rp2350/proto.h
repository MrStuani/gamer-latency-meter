/*
 * medidor-rp2350 — protocolo v2: pacotes dispositivo -> host.
 *
 * Cada mensagem (frame de medicao ou linha de texto "#...") vira:
 *
 *   COBS( ver | kind | len_lo | len_hi | payload[len] | crc_lo | crc_hi ) 0x00
 *
 *   ver   = PROTO_VERSION (2)
 *   kind  = PROTO_KIND_FRAME (1, 20 bytes), PROTO_KIND_TEXT (2, ASCII sem '\n'),
 *           PROTO_KIND_HOLD (3, 40 bytes) ou PROTO_KIND_DETAIL (4, 16 bytes)
 *   crc   = CRC16-CCITT-FALSE (poly 0x1021, init 0xFFFF) de ver..payload, little-endian
 *
 * O COBS garante que 0x00 so aparece como delimitador: se um byte se perde,
 * o host descarta o pacote (CRC ou tamanho nao batem) e se realinha no
 * proximo 0x00. Codigo puro, sem pico-sdk (testado em tests/proto.test.c).
 */
#ifndef PROTO_H
#define PROTO_H

#include <stddef.h>
#include <stdint.h>

#define PROTO_VERSION      2
#define PROTO_KIND_FRAME   1
#define PROTO_KIND_TEXT    2
#define PROTO_KIND_HOLD    3       /* frame de duracao (modo h), 40 bytes */
#define PROTO_KIND_DETAIL  4       /* detalhes do report (F3), 16 bytes */

#define PROTO_FRAME_LEN    20
#define PROTO_MAX_PAYLOAD  240
/* 4 de cabecalho + payload + 2 de CRC, +1 do COBS (bloco <= 254) e +1 do 0x00 */
#define PROTO_MAX_PACKET   (PROTO_MAX_PAYLOAD + 8)

uint16_t proto_crc16(const uint8_t *p, size_t n);

/* COBS sem o delimitador. out precisa de n + n/254 + 1 bytes. */
size_t cobs_encode(const uint8_t *in, size_t n, uint8_t *out);
/* Devolve o tamanho decodificado, ou -1 se a entrada for invalida. */
int    cobs_decode(const uint8_t *in, size_t n, uint8_t *out, size_t cap);

/* Monta o pacote completo, com o 0x00 final, em out (PROTO_MAX_PACKET bytes).
   Devolve o tamanho, ou 0 se len > PROTO_MAX_PAYLOAD. */
size_t proto_pack(uint8_t kind, const void *payload, size_t len, uint8_t *out);

/* O inverso, para os testes (o host faz o mesmo em parser.js): enc sem o 0x00.
   Devolve o tamanho do payload e preenche *kind, ou -1 se o pacote for invalido. */
int    proto_unpack(const uint8_t *enc, size_t n, uint8_t *kind, uint8_t *payload, size_t cap);

#endif
