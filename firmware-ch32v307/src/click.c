/* click — see click.h */
#include <string.h>
#include "click.h"

void click_reset(click_t *c, uint32_t mask)
{
    c->mask   = mask ? mask : CLICK_ANY;
    c->prev   = c->mask;     /* as if all held: a press counts after a release */
    c->active = 0;
    c->level  = 0;
}

uint8_t click_parse_cmd(const char *line, uint32_t *mask)
{
    if (strncmp(line, "BTN ", 4) != 0) return 0;
    line += 4;
    if (strcmp(line, "any") == 0) { *mask = CLICK_ANY; return 1; }
    if (line[0] >= '1' && line[0] <= '8' && line[1] == '\0')
    {
        *mask = CLICK_BUTTON((uint32_t)(line[0] - '0'));
        return 1;
    }
    return 0;
}
