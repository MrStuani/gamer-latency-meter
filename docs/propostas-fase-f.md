# Propostas — fase F (F1, F3 e F4 implementados; F2 não)

Quatro recursos novos, cada um com o mínimo para decidir se vale fazer: o que
resolve, como funcionaria, o que muda no protocolo e o que pode dar errado.
Todos são aditivos: o fluxo atual de medição não muda.

Pinos em uso hoje no medidor (iguais no Pico 2 e no Pico): GP2 (T0),
GP3 (T1_CLICK), GP4 (T1_MOTION).
Os números de pino abaixo são sugestões.

---

## F1. Autoteste

> **Implementado** (medidor v2.2.0, botão **Autoteste** no app). Detalhes em
> `docs/protocol.md`, seção "Autoteste". Compila e passa nos testes; falta
> validar na bancada (`docs/bancada.md`, item 9).

**Problema.** Hoje não há como saber se o medidor mede certo sem outro
instrumento. Um erro de fiação, de clock ou de pareamento só aparece como
"número estranho".

**Proposta.** Um comando `SELFTEST <n> <atraso_us>` faz o Pico gerar `n` pares
T0 → T1 com atraso conhecido e medir os próprios pulsos pelo caminho normal
(PIO0 → pareamento → frames).

- **Gerador:** uma SM do **PIO1**, com contagem de ciclos exata: sobe o pino A
  e, depois de `atraso` ciclos, sobe o pino B. Entre pares, espera mais que o
  `holdoff` e o `rest`.
- **Ligação:** jumpers GP6 → GP2 e GP7 → GP3, cada um com 1 kΩ em série. O
  resistor protege se o CH32 ou o T0 de verdade ficarem ligados (dois drivers
  no mesmo fio). Uma variante sem jumper funciona: o PIO lê a entrada de
  qualquer pino, mesmo com outro bloco dirigindo o pino. Mas ela exige
  desligar o CH32 e o T0 e é fácil esquecer, então a ligação com jumper é
  a recomendada.
- **Critério:** a latência esperada é `atraso` ciclos exatos. O contador anda
  1 a cada 2 ciclos e as duas entradas passam pelo mesmo sincronizador de
  2 ciclos, então o resultado deve ficar dentro de ±2 ciclos (~13 ns no
  Pico 2 a 150 MHz, 16 ns no Pico a 125 MHz). Resposta: `#SELFTEST ok n=500 min=… max=… esperado=…` ou
  `#SELFTEST falhou …` com o primeiro desvio.
- **App:** um botão "Autoteste" em Conexão, com o resultado no log. Opcional:
  ir junto no relatório como "medidor conferido em <data>".

**Cobre:** clock, PIO, pareamento, protocolo e app. **Não cobre:** o CH32 (por
definição) e o T0 físico.

**Riscos.** Erro de ligação na hora do teste. Um `holdoff` alto deixa o teste
lento (o teste usa a configuração atual, ou uma própria e restaura no fim).

---

## F2. Disparo automático do solenoide

**Problema.** A bancada usa um solenoide para bater na fita condutiva, e hoje o
disparo é manual. Disparos em ritmo fixo podem ficar em fase com o polling
(125 µs ou 1 ms) e dar uma distribuição enviesada.

**Proposta.** O comando `AUTO <n> <min_ms> <max_ms> <on_ms>` dispara `n` vezes,
com intervalo sorteado uniformemente em [min, max]; `AUTO STOP` interrompe.
O sorteio desfaz a fase com o polling.

- **Hardware:** saída GP8 → resistor de 100 Ω → gate de um MOSFET canal N de
  nível lógico (ex.: AO3400), com 100 kΩ do gate ao GND. O solenoide fica entre
  +V e o dreno, com um diodo de roda livre em antiparalelo (1N5819 ou 1N4007).
  Use fonte separada para o solenoide e GND comum com o Pico.
- **Segurança:**
  - Tempo máximo ligado imposto pelo **hardware de timer** (pulso de PWM ou
    alarme), não por um laço de software: `on_ms` é limitado a, por exemplo,
    50 ms, e um travamento do core não deixa a bobina ligada.
  - O pino nasce desligado: no reset é entrada, e o pull-down de 100 kΩ segura
    o gate em 0.
  - Erro, `STOP`, `RESET`, desconexão USB ou watchdog desligam a saída.
  - Ciclo de trabalho máximo (ex.: 10%), para a bobina não esquentar.
- **T0 continua vindo da fita**, não do comando do solenoide: o atraso mecânico
  da bobina varia de batida para batida e não entra na medida.
- **App:** campos "disparos / intervalo mín. / máx. / tempo ligado" e um
  botão, combinando com o D4 ("parar após N").

**Riscos.** Corrente da bobina e ruído no GND do Pico (fonte separada; o
diodo é obrigatório). Batidas repetidas podem descolar a fita.

---

## F3. Detalhes do movimento pela UART do CH32

> **Implementado** (CH32 v1.2.0, medidor v2.3.0, app com `report@3`). O que
> mudou em relação a esta proposta: os 2 bytes reservados levam os
> contadores de bordas de PA0 e PA1, e o pacote é ligado à borda por eles (com
> um alinhamento por tempo no começo de cada medição), não pela ordem.
> Detalhes em `docs/protocol.md`. Falta validar na bancada (item 10).

**Problema.** O Pico só vê bordas: sabe *quando* o CH32 viu um report, não *o
quê* (dx, dy, botões). Sem isso não dá para separar "movimento pequeno" de
"movimento grande", nem conferir qual botão gerou o clique.

**Proposta.** O CH32 manda um pacote por report por uma UART dedicada. **O
instante oficial continua sendo a borda de PA0/PA1**; a UART só leva o
conteúdo e nunca entra no cálculo da latência.

- **Ligação:** CH32 PB10 (USART3_TX) → Pico GP5 (UART1_RX), a 3 Mbps. No CH32,
  o envio é por DMA (o canal da USART3_TX no DMA1) a partir da ISR de poll:
  ela só copia 16 bytes e dispara o DMA, sem esperar.
- **Pacote de 16 bytes:**

  ```
  0   1  sync 0xA5
  1   1  seq (u8, +1 por pacote)
  2   4  instante (u32, µs do TIM4 do CH32, só para diagnóstico)
  6   2  dx (i16)
  8   2  dy (i16)
  10  1  botões (bit n = botão n+1)
  11  1  flags: bit0 = subiu PA0, bit1 = pulsou PA1, bit2 = layout adivinhado
  12  2  reservado (0)
  14  2  CRC16-CCITT-FALSE dos bytes 0..13
  ```

- **Banda:** 16 bytes × 10 bits = 160 bits, ou 53 µs a 3 Mbps. Cabe a 8 kHz
  (125 µs) com cerca de 43% de ocupação. Se a UART atrasar, perde-se o
  conteúdo, nunca a medida.
- **Pareamento no Pico:** o k-ésimo pacote com o bit de borda do eixo é
  ligado à k-ésima borda T1 desse eixo desde o START. Um `seq` pulado ou um
  CRC ruim descarta o pacote e conta `detail_lost`; a amostra sai sem
  detalhes.
- **Protocolo para o app:** um `kind` novo (4 = detalhe), com payload pequeno
  (`seq` do frame de medição, dx, dy, botões, flags), mandado depois do
  frame. Um app antigo descarta `kind` desconhecido como `corrupt`.
- **App:** colunas dx/dy/botões nas amostras, filtro por tamanho do movimento
  e os campos no CSV e no JSON (`report@3`).

**Riscos.** A ISR de poll cresce (cópia + disparo de DMA, alguns µs: medir em
PA2). A ligação entre placas fica com mais um fio de 3 Mbps; mantenha-o curto
e junto do GND.

---

## F4. Duração de tecla (teclado)

> **Implementado** (medidor v2.4.0, app com `axes.hold` no `report@3`; o CH32
> não muda). Diferenças desta proposta: não há seletor de dispositivo (o modo
> `h` e o preset "Tecla / botão" bastam, e servem também para botão de mouse);
> `hold_timeout_us` vai de 10 ms a 4 s, default 2 s, porque `hold_t1_ns` é
> u32; o anel do core 1 passou a ter slots de 40 bytes com o tipo e o tamanho.
> A pendência do CH32 se resolveu na leitura do código: PA0 é nível nos dois
> caminhos (mouse e teclado). Detalhes em `docs/protocol.md` e
> `docs/TODO-teclado.md`. Falta validar na bancada (item 11).

O plano está em [`docs/TODO-teclado.md`](TODO-teclado.md), atualizado para o
protocolo v2 na revisão (E6). Resumo:

- Mede `hold_t1` (duração do pressionamento reportado), `hold_t0` (física),
  `press` e `release` (este pode ser negativo).
- Usa as duas bordas de T0 e de T1_CLICK: 4 SMs no PIO0 em modo `h`.
- Vai num frame de hold (`kind = 3`, 40 bytes) com a sessão e o `seq`
  compartilhados com os outros frames.
- O firmware do CH32 não muda: a semântica é "qualquer tecla".

**Pendências antes de implementar:**
- Confirmar que o caminho de teclado do CH32 (`g_click_armed`, que não mudou
  no C5) se comporta como o do mouse ao segurar e soltar.
- Escolher entre o anel do core 1 com slots de 40 bytes ou um anel separado.
- Definir o `report@3`, provavelmente junto com o F3.

---

### Ordem sugerida

F1 primeiro: é barato e valida tudo o que vem depois. Depois F2, que torna a
bancada repetível, e então F3 e F4, que mudam o protocolo e podem dividir o
`report@3`.
