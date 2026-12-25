/*
 * medidor — detalhes do report (F3). Ver detail.h.
 */
#include <string.h>
#include "detail.h"
#include "proto.h"

static uint16_t rd16(const uint8_t *p) { return (uint16_t)(p[0] | (p[1] << 8)); }
static uint32_t rd32(const uint8_t *p) {
    return (uint32_t)p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24);
}

bool det_parse(const uint8_t b[DET_PKT_LEN], det_pkt_t *out) {
    if (b[0] != DET_SYNC || proto_crc16(b, 14) != rd16(b + 14)) return false;
    out->seq        = b[1];
    out->us         = rd32(b + 2);
    out->dx         = (int16_t)rd16(b + 6);
    out->dy         = (int16_t)rd16(b + 8);
    out->buttons    = b[10];
    out->flags      = b[11];
    out->cnt_click  = b[12];
    out->cnt_motion = b[13];
    return true;
}

void det_init(det_t *d, det_fn emit) {
    memset(d, 0, sizeof *d);
    d->emit = emit;
    d->axis = DET_F_CLICK;
}

void det_reset(det_t *d, uint8_t axis) {
    d->axis = axis;
    d->edges = 0;
    d->have_edge = false;
    d->synced = false;
    d->behind = 0;
    d->nw = 0;
}

void det_clear_stats(det_t *d) { d->ok = d->lost = d->bad = d->gap = 0; }

uint32_t det_edge(det_t *d, uint32_t now_us) {
    d->last_edge_us = now_us;
    d->have_edge = true;
    return d->edges++;
}

static void drop_wait(det_t *d, uint8_t i) {
    memmove(&d->w[i], &d->w[i + 1], (size_t)(d->nw - i - 1) * sizeof d->w[0]);
    d->nw--;
}

void det_sample(det_t *d, uint32_t seq, uint32_t edge, uint32_t now_us) {
    if (d->nw == DET_WAIT_N) { if (d->seen) d->lost++; drop_wait(d, 0); }
    d->w[d->nw].seq = seq;
    d->w[d->nw].edge = edge;
    d->w[d->nw].us = now_us;
    d->nw++;
}

void det_poll(det_t *d, uint32_t now_us) {
    while (d->nw && (uint32_t)(now_us - d->w[0].us) > DET_WAIT_US) {
        if (d->seen) d->lost++;          /* sem o fio da UART nao ha o que perder */
        drop_wait(d, 0);
    }
}

static void on_packet(det_t *d, const det_pkt_t *p, uint32_t now_us) {
    d->seen = true;
    if (d->have_pseq) d->gap += (uint8_t)(p->seq - d->pseq - 1u);
    d->have_pseq = true;
    d->pseq = p->seq;

    if (!(p->flags & d->axis) || !d->have_edge) return;
    uint8_t cnt  = d->axis == DET_F_CLICK ? p->cnt_click : p->cnt_motion;
    uint8_t last = (uint8_t)(d->edges - 1u);

    bool near = (uint32_t)(now_us - d->last_edge_us) <= DET_SYNC_MAX_US;
    if (d->synced && near) {
        /* Um pacote atrasado aponta para uma borda anterior; dois seguidos sao os
           contadores que discordam. */
        if ((int8_t)(uint8_t)(cnt - d->offset - last) >= 0) d->behind = 0;
        else if (++d->behind >= 2) d->synced = false;
    }

    if (!d->synced) {
        /* So a borda mais recente, e so se ela acabou de acontecer: o pacote
           chega ~55 us depois dela, e a seguinte (8 kHz) so 125 us depois. */
        if (!near) return;
        d->offset = (uint8_t)(cnt - last);
        d->synced = true;
        d->behind = 0;
    }

    uint8_t idx = (uint8_t)(cnt - d->offset);
    if ((int8_t)(uint8_t)(idx - last) > 0) { d->synced = false; return; }   /* borda que nao houve */

    for (uint8_t i = 0; i < d->nw; i++) {
        if ((uint8_t)d->w[i].edge == idx) {
            uint32_t seq = d->w[i].seq;
            drop_wait(d, i);
            d->ok++;
            d->emit(seq, p);
            return;
        }
    }
}

void det_byte(det_t *d, uint8_t b, uint32_t now_us) {
    if (d->n == 0 && b != DET_SYNC) return;
    d->buf[d->n++] = b;
    if (d->n < DET_PKT_LEN) return;

    det_pkt_t p;
    if (det_parse(d->buf, &p)) {
        d->n = 0;
        on_packet(d, &p, now_us);
        return;
    }
    /* Pacote ruim: recomeca no proximo 0xA5 que ja estiver no buffer. */
    d->bad++;
    uint8_t i = 1;
    while (i < DET_PKT_LEN && d->buf[i] != DET_SYNC) i++;
    d->n = (uint8_t)(DET_PKT_LEN - i);
    memmove(d->buf, d->buf + i, d->n);
}

void det_frame(uint8_t out[DET_FRAME_LEN], uint8_t sess, uint32_t seq, const det_pkt_t *p) {
    uint16_t x = (uint16_t)p->dx, y = (uint16_t)p->dy;
    out[0] = sess;
    out[1] = p->flags;
    out[2] = p->buttons;
    out[3] = 0;
    memcpy(out + 4, &seq, 4);            /* little-endian nos dois chips */
    out[8]  = (uint8_t)x; out[9]  = (uint8_t)(x >> 8);
    out[10] = (uint8_t)y; out[11] = (uint8_t)(y >> 8);
    memcpy(out + 12, &p->us, 4);
}
