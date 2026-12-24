/*
 * click — which HID button state drives the click output (PA0).
 *
 * Pure logic (no registers), so tests/click.test.c runs it on a PC.
 *
 * A button produces a click (PA0 rises) only when it goes from released to
 * pressed while PA0 is low. PA0 falls when the button(s) that raised it are
 * released, whatever else is held. So a stuck or held button no longer hides
 * a click on another one once it is released, and a button already pressed at
 * enumeration counts only after it has been released once.
 *
 * Limitation: PA0 is a level. A button pressed while PA0 is already high
 * cannot make a new rising edge; it is not measured.
 */
#ifndef CLICK_H
#define CLICK_H

#include <stdint.h>

#define CLICK_ANY          0xFFFFFFFFu
#define CLICK_BUTTON(n)    (1u << ((n) - 1u))   /* n = 1..8 */

typedef struct
{
    uint32_t mask;     /* buttons that count (CLICK_ANY or one button) */
    uint32_t prev;     /* last masked button state                     */
    uint32_t active;   /* buttons that raised PA0                      */
    uint8_t  level;    /* PA0: 1 = pressed                             */
} click_t;

/* Start over (enumeration, or a new mask): every button must be seen
   released before its press counts. */
void click_reset(click_t *c, uint32_t mask);

/* One call per decoded report, with the raw button bit mask. Returns the PA0
   level. Short and branch-light: it runs in the poll ISR. */
static inline uint8_t click_update(click_t *c, uint32_t buttons)
{
    uint32_t b = buttons & c->mask;
    uint32_t pressed = b & ~c->prev;   /* released -> pressed since the last report */
    c->prev = b;
    if (!c->level)
    {
        if (pressed) { c->active = pressed; c->level = 1; }
    }
    else
    {
        c->active &= b;
        if (!c->active) c->level = 0;
    }
    return c->level;
}

/* "BTN any" or "BTN 1".."BTN 8" -> mask. 1 = valid command, 0 = not this one. */
uint8_t click_parse_cmd(const char *line, uint32_t *mask);

#endif
