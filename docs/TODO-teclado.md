# Teclado: duração do pressionamento (hold)

Status: **implementado** no medidor v2.4.0 (F4); compila e passa nos testes, falta validar na bancada. O plano original está resumido abaixo; o contrato de dados que vale é o de `docs/protocol.md`.

## Escopo

- Repositório: `gamer-latency-meter`.
- **Firmware WCH/CH32V307 não será alterado.**
- Mudam: firmware RP2350, app web, relatórios, i18n e documentação.
- Métrica principal: duração do pressionamento reportado (`hold_t1`).
- Métricas secundárias: hold físico (`hold_t0`), latência de press e latência de release.
- Sinais: `T0` e `T1_CLICK`, ambos com as duas bordas capturadas.
- Apresentação: gráfico + estatísticas, com exportação nos 4 formatos existentes.
- Semântica: **“qualquer tecla”**. O hold é do sinal `T1_CLICK`, não de uma tecla específica.

## Desenho da medição

```
T0 press ─────────────────────────────┐
   T1 rise ────────────────────────┐   │
                                   │   │
T0 release ────────────────────────┼───┘
   T1 fall ────────────────────────┘

hold_t0  = t0_fall - t0_rise
hold_t1  = t1_fall - t1_rise
press    = t1_rise - t0_rise
release  = t1_fall - t0_fall
```

- `hold_t1` é o dado primário.
- `hold_t0` serve para comparar o físico com o reportado.
- `release` pode ser negativo se o `T1` cair antes do `T0`; nesse caso, marcar a flag de ordem.
- As duas descidas (`t0_fall` e `t1_fall`) podem chegar em qualquer ordem.
- O sample só é válido com as quatro bordas (`t0_rise`, `t0_fall`, `t1_rise`, `t1_fall`).
- Se qualquer borda não chegar dentro do timeout, descartar como `TIMEOUT`.

## Contrato de dados (protocolo v2)

Desde o firmware v2.0.0 toda mensagem do Pico vai num pacote COBS + CRC16
(`docs/protocol.md`, `firmware-rp2350/proto.c`). Não existe mais o magic `0xAA`
nem frame sem delimitador: o hold é um **`kind` novo** no cabeçalho do pacote,
e quem escolhe o tamanho do payload é o `kind`, não um byte do payload.

```
COBS( ver=2 | kind | len_lo | len_hi | payload[len] | crc_lo | crc_hi )  0x00

kind  1 = frame de medição (len = 20)   2 = texto   3 = frame de hold (len = 40, novo)
```

Payload do **frame de hold** (`kind = 3`, 40 bytes, little-endian). Os 8
primeiros bytes seguem o frame de 20 bytes, para o parser e o filtro de sessão
tratarem os dois igual:

```
offset  size  field
0       1     type         0=MEASURE 1=TIMEOUT 2=ORDER 3=DROPPED (mesmos valores)
1       1     mode         2 = hold
2       1     flags        bit0 = T1 caiu antes do T0 (release negativo)
3       1     sessão       o <n> do #ACK START (filtro de sessão do app, B2)
4       4     seq          u32, o mesmo contador dos frames de 20 bytes
8       4     t0_rise      u32 (contagem PIO)
12      4     t0_fall      u32
16      4     t1_rise      u32
20      4     t1_fall      u32
24      4     hold_t1_ns   u32
28      4     hold_t0_ns   u32
32      4     press_ns     u32
36      4     release_ns   i32 (pode ser negativo)
```

- `PROTO_KIND_HOLD = 3` em `proto.h`; o tamanho máximo do payload (240) já
  comporta os 40 bytes. O CRC e o COBS não mudam.
- Um `seq` por evento, compartilhado com os outros frames: um buraco no `seq`
  continua sendo frame perdido (`lost`), e TIMEOUT/ORDER/DROPPED em hold saem
  como frame de hold com os campos de tempo que existirem (os outros em 0).
- O app (`parser.js`) despacha pelo `kind`: `1` → `handleFrame`, `3` →
  `handleHold`, `2` → texto. Pacote com `kind` desconhecido é descartado e
  contado como `corrupt`, então um app antigo ignora o hold sem quebrar.
- O anel core 1 → core 0 tem slots de 40 bytes com o tipo e o tamanho.

## O que foi feito (F4, medidor v2.4.0)

Firmware (`firmware-rp2350/hold.c`, `hold.h`, `main.c`, `measure.c`):
- `CONF` aceita o modo `h` e o 8º campo `hold_timeout_us` (10 ms a 4 s,
  default 2 s: o `hold_t1_ns` u32 satura em 4,29 s, não em 57 s).
- 4 SMs no PIO0 ligadas juntas; o modo c/m continua com 3.
- Filas por SM, processadas em ordem de tempo com volta de 32 bits e 100 µs
  de margem; debounce do T0 nas duas bordas pelo `holdoff_us`.
- Frame `kind = 3` de 40 bytes; o anel do core 1 tem slots de 40 bytes com o
  tipo e o tamanho. `STAT` com `mode=h` e os contadores do hold.

App: modo "Duração do pressionamento" e preset "Tecla / botão" (não houve
seletor de dispositivo); seletor da métrica na tela; campo do
pressionamento mais longo; comparação de sessões por qualquer das 4 métricas.

Relatórios: título próprio ("relatório de duração do pressionamento"); as 4
métricas como seções no `.txt`/`.md` e como blocos no `.csv`; no `.json`,
`axes.hold` com `metrics.*` (stats e display) e `readings` (uma por
pressionamento, com as 4 durações e as flags), no `report@3`. A importação
lê de volta. Sem campo `device`: o `config.mode = "h"` já diz.

Testes: `tests/hold.test.c` (máquina de estados e CONF), F4 em
`tests/fase_f.test.mjs` (parser, tela, relatórios, importação).

Falta a bancada: `docs/bancada.md`, item 11.

## Limitações que a documentação precisa assumir

- O hold é do **sinal any-key** (`T1_CLICK`), não de uma tecla específica.
- Segurar uma tecla gera **um** hold; repetição automática não gera novos samples.
- Em acorde, o hold vai até a **última** tecla soltar.
- A taxa de report do teclado domina a incerteza; os 13 ns são só do timestamp.
- Teclados composite/NKRO/Report ID problemáticos continuam limitados pelo firmware WCH atual.

## Critérios de aceite

- [ ] Modo teclado/hold mostra gráfico e estatísticas das 4 métricas.
- [ ] Relatório hold funciona em txt, md, csv e json.
- [ ] Um press-release gera exatamente um sample válido.
- [ ] T0_fall ausente não gera sample.
- [ ] Mouse e suíte atual sem regressão.
- [ ] Documentação explica claramente o que está dentro e fora da medição.
