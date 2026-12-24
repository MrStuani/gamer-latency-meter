/*
 * poll_sched — when to poll the HID endpoint, relative to the USB SOF.
 *
 * Pure logic (no registers), so tests/poll_sched.test.c runs it on a PC.
 */
#ifndef POLL_SCHED_H
#define POLL_SCHED_H

#include <stdint.h>

#define POLL_TICK_US        125u  /* TIM3 period = one microframe            */
#define POLL_SOF_OFFSET_US  10u   /* the IN goes out this long after the SOF */

enum { SOF_KIND_NONE = 0, SOF_KIND_FRAME = 1, SOF_KIND_MICROFRAME = 2 };

/* Distance between two SOF, in us -> what kind of bus is running. */
uint8_t  poll_sof_kind(uint32_t us);

/* Polling period in 125 us ticks, like a PC host (xHCI):
     high speed      2^(bInterval-1) microframes, bInterval 1..16
     full/low speed  bInterval ms, rounded down to a power of two (max 128 ms) */
uint16_t poll_period_ticks(uint8_t high_speed, uint8_t binterval);

/* The period the firmware uses. like_pc = 0 (make POLL=8k): high speed every
   125 us; full/low speed still every 1 ms, since the ISR may wait up to 200 us
   for a low-speed IN and would eat the next 125 us tick. */
uint16_t poll_period_mode(uint8_t like_pc, uint8_t high_speed, uint8_t binterval);

/* TIM3 count to load at the instant of a SOF, so the next update (= poll)
   comes POLL_SOF_OFFSET_US later. */
uint16_t poll_cnt_at_sof(void);

/* TIM3 count read at a SOF -> phase error in us, -62..62. */
int16_t  poll_phase_err(uint16_t cnt);

/* One call per TIM3 tick. Tick 0 is the one right after the SOF used to lock. */
typedef struct { uint16_t period, left; } poll_sched_t;
void    poll_sched_reset(poll_sched_t *s, uint16_t period);
static inline uint8_t poll_sched_due(poll_sched_t *s)
{
    if (s->left) { s->left--; return 0; }
    s->left = (uint16_t)(s->period - 1u);
    return 1;
}

#endif
