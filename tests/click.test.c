/* Medidor de Latência — testes da regra do clique do CH32 (click.c).
 * Rodar com:  node tests/click.test.mjs
 */
#include <stdio.h>
#include "click.h"

static int pass, fail;
#define EQ(name, got, want) do { long g = (long)(got), w = (long)(want);        \
    if (g == w) pass++; else { fail++; printf("FAIL %s: %ld, esperado %ld\n", name, g, w); } } while (0)

int main(void) {
    click_t c;

    /* qualquer botão: o PA0 segue o clique */
    click_reset(&c, CLICK_ANY);
    EQ("comeca solto", click_update(&c, 0), 0);
    EQ("aperta o 1", click_update(&c, 0x1), 1);
    EQ("segura o 1", click_update(&c, 0x1), 1);
    EQ("solta o 1", click_update(&c, 0x0), 0);

    /* C5: com um botão preso, o clique em outro gera T1 */
    click_reset(&c, CLICK_ANY);
    EQ("2 preso desde a enumeracao", click_update(&c, 0x2), 0);
    EQ("2 continua preso", click_update(&c, 0x2), 0);
    EQ("clique no 1 com o 2 preso sobe", click_update(&c, 0x3), 1);
    EQ("solta o 1 com o 2 preso desce", click_update(&c, 0x2), 0);
    EQ("clique de novo no 1 sobe de novo", click_update(&c, 0x3), 1);
    EQ("e desce de novo", click_update(&c, 0x2), 0);

    /* botão segurado pelo usuário: o clique no outro gera T1 ao soltar o primeiro */
    click_reset(&c, CLICK_ANY);
    click_update(&c, 0);
    EQ("aperta o 2", click_update(&c, 0x2), 1);
    EQ("aperta o 1 com o 2 seguro: sem borda nova", click_update(&c, 0x3), 1);
    EQ("solta o 2: desce, o 1 entrou com o PA0 alto", click_update(&c, 0x1), 0);
    EQ("solta o 1: nada", click_update(&c, 0x0), 0);
    EQ("aperta o 1: sobe", click_update(&c, 0x1), 1);

    /* apertado na enumeração: precisa ser solto antes de contar */
    click_reset(&c, CLICK_ANY);
    EQ("ja apertado na enumeracao nao conta", click_update(&c, 0x1), 0);
    EQ("solto", click_update(&c, 0x0), 0);
    EQ("agora conta", click_update(&c, 0x1), 1);

    /* BTN 1: só o botão 1 */
    click_reset(&c, CLICK_BUTTON(1));
    click_update(&c, 0);
    EQ("BTN 1 ignora o 2", click_update(&c, 0x2), 0);
    EQ("BTN 1 mede o 1", click_update(&c, 0x3), 1);
    EQ("BTN 1 solta o 1", click_update(&c, 0x2), 0);
    click_reset(&c, CLICK_BUTTON(8));
    click_update(&c, 0);
    EQ("BTN 8 mede o bit 7", click_update(&c, 0x80), 1);
    EQ("CLICK_BUTTON(1)", CLICK_BUTTON(1), 1);
    EQ("CLICK_BUTTON(8)", CLICK_BUTTON(8), 0x80);

    /* comando da CDC */
    uint32_t m = 0;
    EQ("BTN any", click_parse_cmd("BTN any", &m), 1); EQ("BTN any mascara", m == CLICK_ANY, 1);
    EQ("BTN 3", click_parse_cmd("BTN 3", &m), 1);     EQ("BTN 3 mascara", m, 0x4);
    EQ("BTN 0 invalido", click_parse_cmd("BTN 0", &m), 0);
    EQ("BTN 9 invalido", click_parse_cmd("BTN 9", &m), 0);
    EQ("BTN x invalido", click_parse_cmd("BTN x", &m), 0);
    EQ("outro comando", click_parse_cmd("FOO", &m), 0);

    printf("%s %d passed, %d failed\n", fail ? "FAIL" : "ok", pass, fail);
    return fail != 0;
}
