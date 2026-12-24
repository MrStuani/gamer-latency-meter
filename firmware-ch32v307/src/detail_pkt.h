/*
 * detail_pkt — the 16-byte report detail packet sent on USART3 (PB10) to the
 * meter (Pico GP5). It carries WHAT the mouse reported; WHEN stays the PA0/PA1
 * edge, which the meter times. The packet never enters the latency.
 *
 *   0   1  sync 0xA5
 *   1   1  seq (u8, +1 per packet, also for packets dropped while DMA was busy)
 *   2   4  CH32 time in us (u32, poll ticks x 125; diagnostics only)
 *   6   2  dx (i16, saturated)
 *   8   2  dy (i16, saturated)
 *   10  1  buttons (bit n = button n+1)
 *   11  1  flags: bit0 = PA0 rose, bit1 = PA1 pulsed, bit2 = guessed layout
 *   12  1  PA0 rise count (u8, after this report)
 *   13  1  PA1 pulse count (u8, after this report)
 *   14  2  CRC16-CCITT-FALSE of bytes 0..13, little-endian
 *
 * The two counters let the meter tie a packet to its T1 edge even after lost
 * packets. Pure code (no registers): tests/detail.test.c runs it on a PC.
 */
#ifndef DETAIL_PKT_H
#define DETAIL_PKT_H

#include <stdint.h>

#define DETAIL_PKT_LEN   16u
#define DETAIL_SYNC      0xA5u
#define DETAIL_F_CLICK   0x01u
#define DETAIL_F_MOTION  0x02u
#define DETAIL_F_GUESSED 0x04u

uint16_t detail_crc16(const uint8_t *p, uint32_t n);

void detail_pack(uint8_t out[DETAIL_PKT_LEN], uint8_t seq, uint32_t us,
                 int32_t dx, int32_t dy, uint32_t buttons, uint8_t flags,
                 uint8_t click_cnt, uint8_t motion_cnt);

#endif
