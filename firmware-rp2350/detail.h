/*
 * medidor — detalhes do report (F3): o CH32 manda, por report do mouse, um
 * pacote de 16 bytes pela UART (PB10 -> GP5, 3 Mbps) com dx, dy, botoes e os
 * contadores de bordas de PA0/PA1 (firmware-ch32v307/src/detail_pkt.h).
 *
 * O instante oficial continua sendo a borda T1 que o PIO marca: o pacote so
 * leva o conteudo e nunca entra na latencia. Este modulo liga cada amostra ao
 * pacote da borda T1 dela:
 *   - conta as bordas T1 do eixo desde o START (det_edge);
 *   - no primeiro pacote com o bit do eixo, se a ultima borda foi ha menos de
 *     DET_SYNC_MAX_US, fixa offset = contador do CH32 - indice da borda;
 *   - dai em diante, indice = contador do pacote - offset: um pacote perdido
 *     nao desalinha os seguintes;
 *   - dois pacotes seguidos, logo apos uma borda, com indice menor que o dela
 *     (borda a mais no Pico, ou CH32 reiniciado) refazem o offset;
 *   - amostra sem pacote em DET_WAIT_US conta como detalhe perdido.
 *
 * Codigo puro, sem pico-sdk (testado em tests/detail.test.c).
 */
#ifndef DETAIL_H
#define DETAIL_H

#include <stdbool.h>
#include <stdint.h>

#define DET_PKT_LEN       16u
#define DET_SYNC          0xA5u
#define DET_F_CLICK       0x01u
#define DET_F_MOTION      0x02u
#define DET_F_GUESSED     0x04u

#define DET_SYNC_MAX_US   400u     /* borda -> fim do pacote: ~55 us esperados */
#define DET_WAIT_US       3000u    /* amostra espera o pacote por isto */
#define DET_WAIT_N        8u

#define DET_UART_BAUD     3000000u
#define DET_PIN_RX        5        /* GP5 = UART1 RX */

/* Payload do pacote PROTO_KIND_DETAIL para o app (16 bytes, little-endian). */
#define DET_FRAME_LEN     16u

typedef struct {
    uint8_t  seq;
    uint32_t us;
    int16_t  dx, dy;
    uint8_t  buttons, flags, cnt_click, cnt_motion;
} det_pkt_t;

/* seq = numero da amostra (frame de medicao) a que o detalhe pertence. */
typedef void (*det_fn)(uint32_t seq, const det_pkt_t *p);

typedef struct {
    det_fn   emit;
    uint8_t  axis;                     /* DET_F_CLICK ou DET_F_MOTION */
    uint8_t  buf[DET_PKT_LEN];
    uint8_t  n;
    uint32_t edges, last_edge_us;
    bool     have_edge, synced;
    uint8_t  offset;
    uint8_t  behind;                   /* pacotes seguidos que apontam para antes da ultima borda */
    bool     have_pseq;
    uint8_t  pseq;
    struct { uint32_t seq, edge, us; } w[DET_WAIT_N];
    uint8_t  nw;
    bool     seen;                     /* algum pacote valido desde o boot */
    /* lidos pelo core 0 no #DET */
    volatile uint32_t ok, lost, bad, gap;
} det_t;

bool     det_parse(const uint8_t pkt[DET_PKT_LEN], det_pkt_t *out);   /* false = CRC/sync */
void     det_init(det_t *d, det_fn emit);                  /* boot */
void     det_reset(det_t *d, uint8_t axis);                /* START/CONF: esquece bordas e espera */
void     det_clear_stats(det_t *d);
uint32_t det_edge(det_t *d, uint32_t now_us);              /* uma borda T1 do eixo; devolve o indice */
void     det_sample(det_t *d, uint32_t seq, uint32_t edge, uint32_t now_us);
void     det_byte(det_t *d, uint8_t b, uint32_t now_us);
void     det_poll(det_t *d, uint32_t now_us);

/* Payload para o app: [0]=sessao [1]=flags [2]=botoes [3]=0 [4..7]=seq da amostra
   [8..9]=dx [10..11]=dy [12..15]=instante do CH32 (us). */
void     det_frame(uint8_t out[DET_FRAME_LEN], uint8_t sess, uint32_t seq, const det_pkt_t *p);

#endif
