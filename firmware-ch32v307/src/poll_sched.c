/* poll_sched — see poll_sched.h */
#include "poll_sched.h"

uint8_t poll_sof_kind(uint32_t us)
{
    if (us >= 122u && us <= 128u)  return SOF_KIND_MICROFRAME;
    if (us >= 990u && us <= 1010u) return SOF_KIND_FRAME;
    return SOF_KIND_NONE;
}

uint16_t poll_period_ticks(uint8_t high_speed, uint8_t binterval)
{
    if (binterval == 0) binterval = 1;               /* invalid: fastest poll */
    if (high_speed)
    {
        if (binterval > 16) binterval = 16;
        return (uint16_t)(1u << (binterval - 1u));
    }
    uint16_t ms = 1;
    while ((uint16_t)(ms * 2u) <= binterval) ms = (uint16_t)(ms * 2u);
    return (uint16_t)(ms * 8u);
}

uint16_t poll_period_mode(uint8_t like_pc, uint8_t high_speed, uint8_t binterval)
{
    if (like_pc) return poll_period_ticks(high_speed, binterval);
    return high_speed ? 1u : 8u;
}

uint16_t poll_cnt_at_sof(void)
{
    return (uint16_t)(POLL_TICK_US - POLL_SOF_OFFSET_US);
}

int16_t poll_phase_err(uint16_t cnt)
{
    int16_t e = (int16_t)((int16_t)cnt - (int16_t)poll_cnt_at_sof());
    if (e >  (int16_t)(POLL_TICK_US / 2u)) e = (int16_t)(e - (int16_t)POLL_TICK_US);
    if (e < -(int16_t)(POLL_TICK_US / 2u)) e = (int16_t)(e + (int16_t)POLL_TICK_US);
    return e;
}

void poll_sched_reset(poll_sched_t *s, uint16_t period)
{
    s->period = period ? period : 1u;
    s->left   = 0;
}
