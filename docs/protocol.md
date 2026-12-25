# Protocolo e arquitetura — Medidor de Latência RP2350

## Arquitetura em camadas

```
┌─────────────┐   T0   ┌────────────────────────────┐  USB-CDC   ┌──────────┐
│ física/user │ ──────▶│  medidor RP2350 (Pico 2)  │ ◀─────────▶│  página  │
│ "tradutor"  │        │  PIO 3×SM + FSM           │   WebSerial│   web    │
│             │T1_CLICK│  pacotes v2 (COBS+CRC16)  │ ─────────▶│          │
│             │T1_MOTN┘└────────────────────────────┘           └──────────┘
```

- **T0** — ground truth: sinal físico (chave/contato mecânico) rewireado pelo
  usuário conforme o teste.
- **T1_CLICK / T1_MOTION** — saídas do circuito "tradutor" (firmware
  CH32V307 — também compila p/ CH32V305, mesma linha `D8C` — que emite
  pulso/level a partir do relatório HID).
- O **RP2350** timestamps as bordas de **T0, T1_CLICK, T1_MOTION** via 3 SMs
  PIO (captura de borda; nunca GPIO IRQ — ver `edge_ts.pio`) e calcula
  a latência **T1 − T0**.

## Timebase (precisão)

Cada SM PIO mantém um contador X de 32 bits, decrescente e livre
(`edge_ts.pio`). A cada `START`/`CONF`/`RESET` o firmware põe X = `0xFFFFFFFF`
nas 3 SMs e as habilita juntas (`pio_enable_sm_mask_in_sync`). O laço gasta
2 ciclos por contagem nas variantes rising/falling, e o tratador de borda
compensa os próprios ciclos, então os contadores permanecem em *lockstep*.
O firmware inverte o valor lido do FIFO (`~X`), o que dá uma contagem
**crescente**; é ela que vai nos frames. Latência:

```
lat_contagens = t1_ts − t0_ts          (mod 2^32; t1_ts/t0_ts já invertidos)
lat_ciclos    = lat_contagens × 2      (laço PIO = 2 ciclos)
lat_ns        = lat_ciclos × 1e9 / f_clk   (satura em 0xFFFFFFFF ≈ 4,29 s)
```

| Parâmetro                    | Valor                     |
|------------------------------|---------------------------|
| Relógio do sistema (default) | 150 MHz (RP2350 / Pico 2) |
| Resolução                    | 2 ciclos PIO              |
| Resolução @150 MHz           | ~13,3 ns                  |
| Pulso mínimo detectável      | ~2 ciclos (~13 ns @150 MHz)|
| Skew de arme entre SMs       | < ~200 ns (ver README: scope) |

> O firmware **não** altera o clock do chip: lê o relógio real com
> `clock_get_hz(clk_sys)` e o reporta na linha `STAT` (`hz=...`). O default do
> Pico 2 é 150 MHz — só use outro valor se o seu build fixar o clock (overclock)
> explicitamente, e confira o `hz=` de qualquer forma.

> ⚠️ Pulso de motion do sensor é estimado em **~10 ns**, na mesma ordem do
> pulso mínimo detectável de ~2 ciclos (~13 ns a 150 MHz) — pulsos tão curtos
> podem ser perdidos dependendo da borda/sync do pino. **Antes de confiar em
> números**, alimente o T1_MOTION com um gerador de pulso de referência no
> osciloscópio.

## Protocolo serial v2 (CDC 115200-8N1; firmware v2.0.0 em diante)

### host → device (linhas ASCII, terminadas em `\n`)

```
CONF <t0pull> <edge> <mode> <holdoff_us> <timeout_us> [<rest_us> <quiet_us> [<hold_timeout_us>]]
    t0pull     f | up | down
    edge       r | f            (qual borda do T0 conta como "ação"; no modo h, o aperto)
    mode       c | m | h        (c=CLICK  m=MOTION  h=duração do pressionamento, v2.4.0)
    holdoff_us µs (T0 ignorado até holdoff_us após o último T0 aceito, default 200000 = 200 ms)
    timeout_us µs (watchdog T0→T1, 100 a 4000000, default 100000; o lat_ns u32 satura em 4,29 s)
    rest_us    µs (T0 precisa ficar em repouso por rest_us antes de rearmar; 0 a 1000000, default 5000, 0 desliga)
    quiet_us   µs (nenhum T1 do eixo nos quiet_us antes do T0; 0 a 1000000, default 5000, 0 desliga)
    hold_timeout_us
               µs (modo h: o pressionamento inteiro, do aperto à última borda,
               dentro disto; 10000 a 4000000, default 2000000; o hold_t1_ns u32
               satura em 4,29 s)

    rest_us e quiet_us são opcionais (desde a v1.1.0): sem eles valem os
    defaults; hold_timeout_us também (v2.4.0), e só vem depois dos dois.
    O #ACK CONF ecoa os 8 campos desde a v2.4.0 (7 até a v2.3.0, 5 na v1.0.1).

START          (zera os contadores, rearma as SMs e inicia a medição;
                responde #ACK START <n>, o número da sessão, desde a v2.1.0)
STOP           (desliga as SMs e descarta o T0 pendente)
STAT           (status/contadores em texto, prefixo '#')
VERSION        (versão do firmware)
RESET          (para, zera os contadores e volta à config default)
SELFTEST <n> <atraso_us>
               (autoteste, desde a v2.2.0: n de 1 a 2000, atraso de 1 a 10000 µs;
                ver "Autoteste" abaixo)
```

O core 0 responde e põe CONF, START, STOP, RESET e SELFTEST numa fila para o core 1,
que os executa **na ordem em que chegaram** (desde a v2.1.0; antes, comandos
que chegassem juntos rodavam sempre na ordem RESET, CONF, STOP, START, e um
segundo CONF podia sobrescrever o primeiro). Cada CONF leva a sua config e
cada START o seu número. Com a fila cheia (7 comandos que o core 1 ainda não
executou, o que não deve acontecer) a resposta é `#ERR ocupado` e o comando
não vale.

Exemplos:
```
CONF f r c 200000 100000 5000 5000
CONF up f m 200000 100000 0 2000
CONF up f h 10000 100000 5000 5000 2000000
START
```

### device → host: pacotes

Toda mensagem do dispositivo (frame de medição ou resposta de texto) vai num
pacote (`firmware-rp2350/proto.c`, lido por `parser.js`):

```
COBS( ver | kind | len_lo | len_hi | payload[len] | crc_lo | crc_hi )  0x00

ver   1  versão do protocolo = 2
kind  1  1 = frame de medição (len = 20)   2 = texto (ASCII, sem '\n')
         3 = frame de duração (len = 40, modo h)   4 = detalhes do report (len = 16, v2.3.0)
len   2  tamanho do payload, little-endian (máx. 240)
crc   2  CRC16-CCITT-FALSE (poly 0x1021, init 0xFFFF, sem reflexão) de ver..payload, LE
```

- O **COBS** troca cada `0x00` do conteúdo, então `0x00` só aparece como fim de
  pacote. O host junta bytes até um `0x00`, decodifica e confere versão,
  tamanho e CRC. Pacote inválido é descartado e contado (`corrupt`); o
  próximo `0x00` realinha o stream. Um byte perdido custa só o pacote em que
  caiu (antes, com frames `0xAA` sem delimitador, podia custar centenas de
  amostras e gerar uma falsa).
- **Frames perdidos**: cada `seq` gera exatamente um frame (MEASURE, TIMEOUT,
  ORDER ou DROPPED), então um buraco no `seq` é frame perdido (`lost` no app).
  O `START` zera o `seq`: com número de sessão (v2.1.0) o primeiro esperado é
  o 1, e um primeiro `seq` 5 conta 4 perdidos. Depois de "Limpar" no meio da
  medição, ou com o firmware v2.0.x, o primeiro `seq` não conta perda.
- Vetores de referência, conferidos pelos testes dos dois lados:
  CRC de `"123456789"` = `0x29B1`; o texto `#ACK START` vira
  `04 02 02 0A 0D 23 41 43 4B 20 53 54 41 52 54 61 75 00`.
- **Compatibilidade**: o app novo só fala v2. O firmware até a v1.1.0 mandava
  frames `0xAA` de 20 bytes e linhas terminadas em `\n`; o app reconhece o
  `#VER ... v1.x` em texto puro e pede para regravar o Pico. Os comandos do
  host não mudaram.

Texto (respostas a comandos) começa com `#` (`#ACK ...`, `#STAT ...`,
`#ERR ...`, `#VER ...`).

Payload do **frame de medição** (20 bytes, little-endian):

```
offset tamanho campo
0      1      type   0=MEASURE 1=TIMEOUT 2=ORDER 3=DROPPED
1      1      mode   0=click  1=motion
2      1      flags  (reservado, 0)
3      1      sessão (u8: o <n> do #ACK START; 0 no firmware v2.0.x)
4      4      seq    (u32, sequencial da medição)
8      4      t0_ts  (u32, contador PIO do T0)
12     4      t1_ts  (u32, contador PIO do T1 ativo)
16     4      lat_ns (u32)
```

- **MEASURE** — latência válida: `lat_ns` = `(t1_ts − t0_ts) × 2` ciclos, em ns.
- **TIMEOUT** — T0 foi aceito e o T1 ativo não veio dentro de `timeout_us`
  (watchdog, medido com `time_us_32()` no core 1); o T0 pendente é descartado.
- **ORDER** — um T1 do eixo veio *antes* do T0: ou o T1 lido na mesma volta é
  anterior ao T0 pendente (diferença ≥ 2^31 contagens), ou houve T1 nos
  `quiet_us` anteriores ao T0 (aí `t1_ts` é esse T1, e o T0 não fica pendente).
  Em movimento contínuo é o esperado; no clique, suspeite da fiação do T0.
- **DROPPED** — um novo T0 foi aceito antes do T1 do anterior; o T0 antigo é
  descartado e o novo passa a ser o pendente. Sinal de eventos muito rápidos.

Um T1 do eixo ativo sem T0 pendente não gera frame: só incrementa `stray`.

**Número da sessão** (desde a v2.1.0): cada `START` recebe um número de 1 a
255 (depois de 255 volta a 1; o 0 fica para "sem número"). Quem decide é o
core 0, ao responder `#ACK START <n>`; o core 1 o copia quando executa o
`START`, e cada frame leva o número de quando foi criado. Frames que ainda
estavam no anel (512) saem com o número anterior. O app limpa a sessão antes
de enviar o `START`, descarta todo frame até o ACK e, depois dele, os de outro
número. Com o firmware v2.0.x (`#ACK START` sem número, byte 3 sempre 0) o app
aceita qualquer frame depois do ACK.

## Comportamento do par (neutraliza crosstalk)

Em cada modo **apenas o T1 do eixo em teste** casa com o T0:

| Mode   | casa T0 com | ignora (descarta) |
|--------|-------------|-------------------|
| CLICK  | T1_CLICK    | T1_MOTION (crosstalk de sensor) |
| MOTION | T1_MOTION   | T1_CLICK          |

Eventos do eixo inativo são drenados e não geram medição nem travam a FSM.

## Pareamento (`on_t0` / `on_t1` em `firmware-rp2350/main.c`)

Não há uma FSM explícita: o core 1 drena os FIFOs (T0 primeiro, depois o T1 do
eixo ativo) e mantém um único T0 **pendente**.

```
parado ─START─▶ medindo
T0  com t − último_T0_aceito < holdoff ─▶ ignorado (debounce)
T0  sem rest_us de repouso antes dele  ─▶ ignorado, bounce++
T0  com T1 há menos de quiet_us        ─▶ ORDER (t1_ts = esse T1); nada pendente
T0  aceito, sem pendente               ─▶ pendente = T0
T0  aceito, com pendente               ─▶ DROPPED(pendente antigo); pendente = T0
T1  sem pendente                       ─▶ stray++
T1  com pendente, t1 antes de t0       ─▶ ORDER; pendente limpo
T1  com pendente                       ─▶ MEASURE; pendente limpo
pendente há mais de timeout_us         ─▶ TIMEOUT; pendente limpo
STOP / RESET                           ─▶ parado; pendente limpo
```

- **Holdoff** conta a partir do último T0 **aceito**, não do fim da medição:
  bordas de bounce do switch logo após a ação não viram novas medições.
- **Repouso** (`rest_us`): o PIO só entrega bordas ativas, então o core 1 lê o
  nível do pino T0 a cada volta, depois de drenar os FIFOs. O T0 só rearma
  depois de `rest_us` seguidos em repouso; toda borda ativa reinicia a
  contagem, então o bounce ao *soltar* (depois do holdoff) não vira medição.
  Depois de `START`/`CONF` o primeiro T0 também espera `rest_us`.
- **Silêncio** (`quiet_us`): em movimento contínuo chega um T1 a cada 125 µs, e
  o T0 casaria com o pulso de um movimento anterior. Um T0 a menos de
  `quiet_us` do último T1 do eixo (casado ou não) vira ORDER. Rearmar as SMs
  esquece o último T1, porque o contador do PIO recomeça.

## Duração do pressionamento (modo `h`, F4, desde a v2.4.0)

Mede quanto tempo uma tecla (ou botão do mouse) fica apertada, do lado físico
(T0) e do lado reportado ao PC (T1_CLICK = PA0 do CH32, alto enquanto um botão
ou qualquer tecla está apertado). O firmware do CH32 não muda.

```
hold_t1  = t1_desce - t1_sobe     (duração reportada, o dado principal)
hold_t0  = t0_solta - t0_aperta   (duração física)
press    = t1_sobe  - t0_aperta   (latência do aperto, a mesma do modo c)
release  = t1_desce - t0_solta    (latência da soltura; negativa se o T1 desce antes)
```

São 4 SMs no PIO0, ligadas juntas (mesma base de tempo): SM0 = T0 na borda
de `edge` (aperto), SM1 = GP3 subindo, SM2 = GP3 descendo, SM3 = T0 na outra
borda (soltura). O GP4 não é lido. O core 1 põe cada borda numa fila por SM e
as processa em ordem de tempo (comparação com volta de 32 bits), só depois de
100 µs, para não tratar uma borda antes de outra mais antiga que ainda não
saiu de outra FIFO (`firmware-rp2350/hold.c`).

- O `holdoff_us` faz o debounce do T0 **nas duas bordas**: um aperto até
  `holdoff_us` depois do último aperto ou da última soltura, e uma soltura até
  `holdoff_us` depois do aperto, são `bounce`. Numa tecla, 5 a 10 ms (preset
  "Tecla / botão" do app); os 200 ms do clique cortariam toques curtos.
- `rest_us` e `quiet_us` valem como no modo c: o aperto precisa de T0 parado
  por `rest_us`, e um aperto com o T1 alto ou com o T1 subindo nos `quiet_us`
  antes vira ORDER (o T1 não é deste aperto).
- A amostra sai quando chegaram as quatro bordas; as duas descidas podem vir
  em qualquer ordem.
- TIMEOUT: o T1 não subiu em `timeout_us`, ou o pressionamento passou de
  `hold_timeout_us` (T1 ou T0 que não desceram).
- DROPPED: novo aperto com o anterior ainda esperando a descida do T1.
- Sem T0 esperando, uma subida de T1 conta `stray`.

Cada pressionamento vai num pacote `kind = 3`, 40 bytes, little-endian. Os 8
primeiros bytes seguem o frame de 20, e o `seq` é o mesmo contador:

```
0   1  tipo        0=MEASURE 1=TIMEOUT 2=ORDER 3=DROPPED
1   1  modo        2
2   1  flags       bit0 = T1 desceu antes do T0 (release negativo)
3   1  sessão      o <n> do #ACK START
4   4  seq         u32
8   4  t0_aperta   u32 (contagem PIO, 1 = 2 ciclos; 0 quando não houve)
12  4  t0_solta    u32
16  4  t1_sobe     u32
20  4  t1_desce    u32
24  4  hold_t1_ns  u32
28  4  hold_t0_ns  u32
32  4  press_ns    u32
36  4  release_ns  i32
```

Num TIMEOUT ou DROPPED vão as bordas e os tempos que existirem; o resto é 0.
Os detalhes do report (F3) não são associados no modo h.

## Estatísticas expostas (`STAT`)

```
#STAT run=<0|1> mode=<c|m|h> ok=<n> timeouts=<n> drops=<n> order=<n> stray=<n> bounce=<n> fifo_full=<n> ring_ovf=<n> stall_t0=<n> stall_t1=<n> sess=<n> hz=<clk_sys>
```

| Campo | Significado |
|-------|-------------|
| `run` | 1 = medindo (depois de `START`), 0 = parado |
| `mode` | eixo em teste (`c` clique, `m` movimento) |
| `ok` | frames MEASURE gerados |
| `timeouts` / `drops` / `order` | frames TIMEOUT / DROPPED / ORDER gerados |
| `stray` | T1 do eixo ativo sem T0 pendente (não geram frame) |
| `bounce` | T0 ignorados por não terem `rest_us` de repouso antes (desde a v1.1.0) |
| `fifo_full` | vezes em que o FIFO do T0 estava cheio ao ser lido (bordas podem ter se perdido) |
| `ring_ovf` | frames descartados porque o anel core 1 → core 0 (512 frames) estava cheio |
| `stall_t0` / `stall_t1` | voltas do core 1 em que a SM do T0 / do T1 do eixo em teste perdeu ao menos uma borda: flag `RXSTALL` do `FDEBUG`, marcada quando o `push noblock` encontra o FIFO cheio (desde a v2.1.0) |
| `sess` | número da sessão a que os contadores pertencem: o core 1 só o troca depois de zerá-los no `START`. O app ignora os contadores de um STAT de outra sessão (desde a v2.1.0) |
| `hz` | relógio real do sistema (`clock_get_hz(clk_sys)`) |

O app mostra `bounce` e as perdas no medidor, exporta todos esses contadores e
alerta (tela, log e relatório) quando `fifo_full`, `ring_ovf`, `stall_t0` ou
`stall_t1` passa de zero: a medição pode ter perdido bordas.

No modo h os contadores são os do pressionamento (`ok` = amostras, `bounce`
inclui as solturas com bounce) e `fifo_full` soma as bordas perdidas com uma
fila interna cheia.

Todos os contadores são zerados por `START` e `RESET`. O resto da configuração
ativa (pull, borda, holdoff, timeout, repouso, silêncio, duração máxima) vem no
eco do `#ACK CONF`.

## Relatórios (lado web)

O `STAT` é diagnóstico bruto; a camada web (`report.js`) é quem converte os
frames em algo legível. Regras de conversão — o firmware **nunca** muda unidades:

```
lat_µs   = lat_ns / 1e3        (exibição abaixo de 1 ms)
lat_ms   = lat_ns / 1e6        (exibição a partir de 1 ms)
unidade  = µs se a mediana do eixo < 1 ms, senão ms   (1 unidade por bloco)
```

| Formato | Conteúdo |
|----------|----------|
| `.txt` | cabeçalho (data, `#VER`, `hz=`, resolução, config, duração, descartados — incluindo perdidos e corrompidos), seções por eixo, min/mediana/média/p95/p99/máx/desvio, histograma ASCII e as 20 piores amostras com `seq` |
| `.md` | os mesmos números em tabelas Markdown |
| `.csv` | bloco por eixo (no modo h, por métrica): metadados em `#`, colunas `"sample","seq","latency_us|latency_ms"` (+ `dx,dy,buttons` nos blocos com detalhe), BOM UTF-8 |
| `.json` | `schema: gamer-latency-meter/report@3`; `stats` em ns exatos + `display` formatado; `readings` com `seq` + `latency_ns` (+ `dx`, `dy`, `buttons` quando houve detalhe, F3, e `guessed: true` se o CH32 adivinhou o layout do report); `filter` do movimento; `meta` = o que foi medido (`mouse`, `mouse_firmware`, `polling`, `switch_mode`, `t0_source`, `translator`, `note`; `null` quando vazio). No modo h (F4) o único eixo é `axes.hold`: `metrics.hold_t1/hold_t0/press/release` com `stats` e `display`, e `readings` com `seq`, `hold_t1_ns`, `hold_t0_ns`, `press_ns`, `release_ns` (pode ser negativo) e `flags`; `config` leva `hold_timeout_us`. O `report@2` era o `report@1` com `meta` e `started_at`. Exportar todas as sessões gera `schema: gamer-latency-meter/sessions@1` com `exported_at` e `reports`; o app importa `report@1`, `@2`, `@3` e `sessions@1`. |

Decisões deliberadas:

- **Percentis por nearest-rank** (`p50`/`p95`/`p99`) sobre o array ordenado.
- **Histograma limitado ao p99** — as 20 faixas cobrem `min → p99` e tudo acima
  cai na última (`≥ x`), para que um outlier não achate a distribuição.
- **Idioma só na superfície, nunca nos dados.** `.txt`/`.md` e as linhas `#` do
  `.csv` seguem o idioma da interface; o **bloco de dados do `.csv`**
  (`sample`,`seq`,`latency_us|latency_ms`) e as **chaves do `.json`** ficam
  sempre em inglês, para que duas pessoas em idiomas diferentes gerem colunas
  idênticas. Schema legível por máquina não pode variar.
- **Locale só na exibição.** Valores numéricos em prosa passam por
  `Intl.NumberFormat` do idioma da UI (pt-BR mostra `1,08 ms`, o resto
  `1.08 ms`), mas a coluna de dados do CSV e os campos numéricos do JSON usam
  **ponto e sem separador de milhar**. Como `Intl` arredonda empates para
  cima, `1.005` aparece como `1,01` na tela e `1.00` no CSV — divergência de
  arredondamento conhecida e aceita, já que o dado bruto é sempre o mesmo.
- **`t0_ts`/`t1_ts` não são exportados**: `lat_ns` já é o resultado e o clock vem
  no cabeçalho (`hz=`), então nada se perde.
- Metadados em `.csv` nunca contêm aspas cruas (senão o Excel engole linhas
  seguintes); os cabeçalhos ficam entre aspas duplas.

## Detalhes do report (F3, medidor v2.3.0 e CH32 v1.2.0)

Um fio a mais, CH32 `PB10` (USART3 TX) → Pico `GP5` (UART1 RX), 3 Mbps 8N1.
O CH32 manda um pacote de 16 bytes por report do mouse, por DMA, a partir da
ISR de poll e depois das bordas de PA0/PA1 (`firmware-ch32v307/src/detail_pkt.h`):

```
0   1  sync 0xA5
1   1  seq (u8, +1 por pacote; também nos pulados com o DMA ocupado)
2   4  instante do CH32 em µs (u32, ticks de poll × 125; só diagnóstico)
6   2  dx (i16, saturado)
8   2  dy (i16, saturado)
10  1  botões (bit n = botão n+1)
11  1  flags: bit0 = PA0 subiu, bit1 = PA1 pulsou, bit2 = layout adivinhado
12  1  contador de subidas de PA0 (u8, depois deste report)
13  1  contador de pulsos de PA1 (u8, depois deste report)
14  2  CRC16-CCITT-FALSE dos bytes 0..13, little-endian
```

16 bytes levam 53 µs a 3 Mbps: cabem nos 125 µs de um mouse de 8 kHz. Se o
DMA ainda estiver ocupado, o pacote é pulado (o `seq` anda do mesmo jeito).

**O instante oficial continua sendo a borda T1** que o PIO marca. No medidor
(`firmware-rp2350/detail.c`), o core 1 conta as bordas T1 do eixo em teste
desde o START. No primeiro pacote com o bit do eixo, se a última borda foi há
menos de 400 µs (o pacote chega ~55 µs depois dela), fixa
`offset = contador do CH32 − índice da borda`. Daí em diante o pacote aponta
a sua borda pelo contador, e um pacote perdido não desalinha os seguintes. Um
pacote que aponte uma borda que ainda não aconteceu desfaz o alinhamento, e dois
seguidos que apontem para antes da borda recém-vista o refazem. Uma
amostra sem pacote em 3 ms conta como detalhe perdido (só depois de algum
pacote válido: sem o fio nada é perdido).

Para o app vai um pacote `kind = 4` logo depois do frame da amostra:

```
offset tamanho campo
0      1      sessão (a mesma do frame)
1      1      flags (as do CH32)
2      1      botões
3      1      0
4      4      seq da amostra (u32)
8      2      dx (i16)
10     2      dy (i16)
12     4      instante do CH32 (µs)
```

Depois de cada `#STAT` sai uma linha com os contadores dos detalhes:

```
#DET on=<0|1> ok=<n> lost=<n> bad=<n> gap=<n> sess=<n>
```

`on` = algum pacote válido desde o boot; `ok` = amostras com detalhe;
`lost` = amostras sem; `bad` = pacotes com CRC ou byte ruim; `gap` = pacotes
que faltaram no `seq` do CH32. Zerados no `START` e no `RESET`.

## Autoteste (`SELFTEST`, desde a v2.2.0)

O Pico gera `n` pares T0 → T1 com atraso exato e mede os próprios pulsos pelo
caminho normal (PIO0 → pareamento). Confere clock, PIO, sincronizador de
entrada e pareamento; não confere o CH32 nem o T0 físico.

- **Ligação:** jumpers GP6 → GP2 e GP7 → GP3, cada um com 1 kΩ em série, e
  o CH32 desligado do GP3 (ele venceria o resistor). Fora do autoteste (e desde o
  boot) GP6 e GP7 ficam soltos: entrada sem pull e sem buffer de entrada, e
  os jumpers podem ficar no lugar.
- **Gerador:** 1 SM do PIO1 (`selftest.pio`). Sobe GP6, espera um número
  exato de ciclos e sobe GP7; os dois ficam altos por atraso + 1 ms e descem.
  Um par a cada atraso + 5 ms. O atraso em ciclos é arredondado para par (o
  contador anda 1 a cada 2 ciclos).
- **Configuração própria:** T0 na subida, eixo clique, holdoff = atraso +
  3 ms, timeout = atraso + 1 ms, repouso e silêncio de 1 ms. A configuração e
  os contadores do usuário não mudam, e nenhum frame vai para o host.
- **Critério:** cada amostra dentro de ±1 contagem (±2 ciclos) do esperado.
- **Respostas:** `#ACK SELFTEST <n> <atraso_us>` na hora; o resultado vem
  num pacote de texto quando o teste acaba (≈ 5 ms + n × período):

```
#SELFTEST ok n=<amostras>/<pedidos> esperado_ns=<ns> min_ns=<ns> max_ns=<ns> fora=<n> primeiro_ns=<ns> timeouts=<n> order=<n> dropped=<n> stray=<n>
#SELFTEST falhou motivo=<m> (mesmos campos)
#SELFTEST falhou motivo=medindo
```

| `motivo` | quando |
|---|---|
| `sem_t0` | nenhum T0 chegou (jumper GP6 → GP2) |
| `sem_t1` | T0 chegou, T1 nunca (jumper GP7 → GP3, ou o CH32 ligado no GP3) |
| `desvio` | alguma amostra fora de ±2 ciclos; `primeiro_ns` é a primeira |
| `perdas` | faltou amostra, ou houve timeout, order, dropped ou T1 solto |
| `interrompido` | outro comando da fila (CONF, START, STOP, RESET) chegou antes do fim |
| `medindo` | o START estava na fila antes do SELFTEST |

- **Erros:** `#ERR SELFTEST sintaxe`, `#ERR SELFTEST faixa`, e
  `#ERR SELFTEST medindo` com a medição rodando.

## Pinos (Pico 2 e Pico)

| Pino GPIO | Função          |
|-----------|-----------------|
| GP2       | T0 (ground truth, rewireável) |
| GP3       | T1_CLICK (saída do tradutor)  |
| GP4       | T1_MOTION (saída do tradutor) |
| GP5       | detalhes do report (UART1 RX, 3 Mbps, do PB10 do CH32) |
| GP6       | autoteste: saída para o T0 (jumper com 1 kΩ até GP2) |
| GP7       | autoteste: saída para o T1 (jumper com 1 kΩ até GP3) |
| USB       | CDC (config/dados)            |

Alterações de pino/especificações nos `#define` de `main.c`.