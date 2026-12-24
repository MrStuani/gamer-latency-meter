# TODO — Teclado: duração do pressionamento (hold)

Status: planejamento fechado, implementação pendente (adiada). Contrato de dados reescrito para o protocolo v2 na revisão E6.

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
- O anel core 1 → core 0 hoje tem slots de 20 bytes (`RING_N`). Para o hold:
  slots de 40 bytes com o tamanho junto, ou um anel separado.

## Fase 1 — RP2350 + PIO

- [ ] Criar `MODE_HOLD=2`; `CONF` aceita modo `h`.
- [ ] Em hold, usar **4 SMs no PIO0**: `T0 rise`, `T0 fall`, `T1 rise`, `T1 fall`, com `pio_enable_sm_mask_in_sync(pio, 0xF)`.
- [ ] Preservar o modo mouse atual (3 SMs: T0, T1_CLICK, T1_MOTION).
- [ ] Usar `cfg.t0_rising` para definir qual borda do T0 é o “press” (T0 pode ser ativo alto ou baixo).
- [ ] Ler e intercalar as 4 FIFOs por timestamp, com comparação wrap-aware de 32 bits.
- [ ] FSM: `T0 press → T1 rise → T1 fall + T0 fall`; aceitar as duas descidas em qualquer ordem e marcar `release_before_t0`.
- [ ] Debounce do T0 nas duas bordas; reutilizar `holdoff_us` (preset de teclado com 5–10 ms).
- [ ] Timeout de press/T0 release usando `timeout_us`; novo `hold_timeout_us` opcional (8º argumento do `CONF`, depois de `rest_us` e `quiet_us`; default ~5 s).
- [ ] Descartar como `TIMEOUT` se qualquer uma das quatro bordas não chegar.
- [ ] Calcular `hold_t1`, `hold_t0`, `press` e `release`; tratar wrap e limite de ~57 s.
- [ ] Emitir o frame de hold (`kind = 3`, 40 bytes) com `proto_pack`; ajustar ring/drain para frames de 20 e 40 bytes.
- [ ] `STAT` passa a imprimir `mode=h` e os contadores de hold.
- [ ] Validar no osciloscópio que as 4 SMs continuam em lockstep.

## Fase 2 — Web app

- [ ] Seletor “Dispositivo: mouse/teclado”, persistido em `localStorage`.
- [ ] Modo “Key hold (T1_CLICK)” em teclado; esconder/ignorar motion.
- [ ] Parser: despachar `kind = 3` para `handleHold` e novo `DATA.hold`; mesmo filtro de sessão e regra de `seq`.
- [ ] Guardar `{seq, holdT1, holdT0, press, release, flags, timestamps}`.
- [ ] Seletor de métrica para gráfico/estatísticas: `hold T1` (default), `hold T0`, `press`, `release`.
- [ ] Gráfico de dispersão `seq × métrica` e histograma da métrica ativa.
- [ ] Cards de estatísticas para as 4 métricas: min, mediana, média, p95, p99, max, std.
- [ ] Config: enviar `CONF ... h ... <hold_timeout_us>`; preset de teclado (contato/chave, holdoff maior).
- [ ] Adaptar textos, legendas e estados vazios para teclado/hold.
- [ ] Manter o fluxo de mouse sem alterações visuais.

## Fase 3 — Relatórios + i18n

- [ ] Título próprio: “KEYBOARD HOLD REPORT”.
- [ ] Eixo aditivo `hold` com 4 métricas: `hold_t1`, `hold_t0`, `press`, `release`.
- [ ] `.txt`/`.md`: sumário por métrica; histograma e “piores samples” para `hold_t1`.
- [ ] `.csv`: um bloco por métrica, mantendo `"sample","seq","latency_us|ms"`; unidade escolhida pela mediana de cada métrica.
- [ ] `.json`: `axes.hold.metrics.*` com stats, display e readings; subir para `report@3` (o app continua lendo `report@1`/`@2`) e incluir `device`.
- [ ] Metadados: `device=keyboard`, `mode=h`, `hold_timeout_us`.
- [ ] Novas chaves i18n nos 10 idiomas e paridade no `tests/i18n.test.mjs`.
- [ ] Exportar hold nos 4 formatos; mouse continua exportando click/motion como hoje.

## Fase 4 — Testes

- [ ] Node: pacote `kind = 3`, 4 métricas, frames de medição e de hold misturados no mesmo stream, `kind` desconhecido descartado, i18n.
- [ ] Relatório: fixtures de hold para txt/md/csv/json, incluindo `release_ns` negativo.
- [ ] App smoke: seleção de teclado, modo hold, injeção de frames e exportação.
- [ ] Hardware: hold curto/longo, bounce, acorde, modificador, repetição, release + novo press, timeout, mouse sem regressão.
- [ ] Critérios: 1 sample por press-release; repetição não gera sample; T0_fall ausente vira timeout; mouse continua passando 110/181/56.

## Fase 5 — Documentação

- [ ] README: seção “Keyboard hold duration”, wiring do T0, o que é `hold_t1` vs `hold_t0`.
- [ ] `docs/protocol.md`: `mode=h`, pacote `kind = 3` (payload de 40 bytes), argumento novo do `CONF`, `STAT mode=h`.
- [ ] Explicar que `press`/`release` são derivados e que `release` pode ser negativo.
- [ ] Ressalvas: “qualquer tecla”; scan/debounce do teclado está dentro da medição; a resolução de 13 ns não é a resolução do hold; não mede polling rate; não distingue tecla.
- [ ] Registrar que o firmware WCH não foi alterado e que teclados não suportados por ele continuam fora do escopo.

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
