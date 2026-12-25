# Roteiro de bancada — o que só a placa responde

O medidor roda em duas placas: Pico 2 (RP2350) e Pico (RP2040). Tudo o que
mudou na revisão (fases A a F) passa nos testes no PC e compila para as duas,
mas **nada foi validado em hardware**. Este roteiro lista o que conferir, o
resultado esperado e o espaço para anotar.

**Antes de começar**

- **Firmwares.** O "antes" é o commit `e656c56` (anterior ao patch). O
  "depois" é o branch `revisao` (CH32 `v1.2.0`, medidor `v2.4.0`). Em cada
  medida, anote a versão do CH32 (o log de boot mostra a versão e o modo) e
  qual medidor fez a medida: o `#VER` no app diz `medidor-rp2350` (Pico 2) ou
  `medidor-rp2040` (Pico). Os itens 1 a 7 valem para as duas placas; o item 8
  compara uma com a outra.
- **Não compare medidas de antes e de depois do patch entre si.** O patch muda
  a fase do poll em relação ao SOF, então o valor absoluto muda por
  construção. Compare só dentro do mesmo firmware.
- **T0:** contato metálico na fita condutiva (borda limpa, como uma chave). A
  latência do app inclui o curso do botão. Use a mesma montagem em todos os
  itens e não mexa na fita entre medidas que serão comparadas.
- **Osciloscópio de 1 canal.** Os atrasos entre dois sinais (item 5) são
  medidos pelo próprio Pico, que é um medidor de 2 canais com ~13 ns.
- No app, preencha o campo **O que foi medido** (mouse, firmware, polling,
  tradutor). Use **Parar após N amostras** (500), exporte cada sessão em JSON
  (**Exportar sessão**) e guarde os arquivos junto deste roteiro.

---

## 1. O log mostra `[poll] locked to SOF`? (A1)

**Como.** Abra a porta CDC do CH32 (115200) e ligue o mouse. Depois da
enumeração deve aparecer:

```
ch32v307-usbhid-latency v1.2.0
Clk: 144 MHz, poll mode: bInterval (like a PC)
...
[poll] locked to SOF (HS, 125us), mode=bInterval bInterval=1 -> every 125 us
```

Repita com 3 mouses diferentes e ligando de novo 5 vezes.

**Esperado.** `locked to SOF` todas as vezes. Durante 10 minutos de medição,
nenhum `[poll] warn: phase lost`.

| Mouse | HS/FS/LS | Linha `[poll]` (copie) | `phase lost` em 10 min? |
|---|---|---|---|
| mouse de 8 kHz (24/12/2026) | HS | `[poll] locked to SOF (HS, 125us), mode=bInterval bInterval=1 -> every 125 us` | um, logo antes de `Device removed`; travou de novo ao reconectar. Falta confirmar se o mouse foi tirado |
| | | | |
| | | | |

## 2. Cinco religadas do CH32, 500 cliques cada, antes e depois (A1)

**Como.** Com o mesmo mouse e a mesma fita: desligue e ligue o CH32 (o mouse
fica plugado nele), meça 500 cliques e anote a mediana. Faça isso 5 vezes com
o firmware "antes" e 5 com o "depois".

**Esperado.** Com o "depois", as 5 medianas ficam mais próximas entre si: a
fase do poll não muda mais a cada boot. A dispersão entre religadas deve
cair; o valor absoluto pode mudar.

| Religada | Antes: mediana (µs) | Antes: p95 | Depois: mediana (µs) | Depois: p95 |
|---|---|---|---|---|
| 1 | | | | |
| 2 | | | | |
| 3 | | | | |
| 4 | | | | |
| 5 | | | | |
| **amplitude (máx − mín das medianas)** | | | | |

## 3. Mouse de 1 kHz nos modos `bInterval` e 8 kHz (A2)

**Como.** Use um mouse Full Speed de 1 kHz (ou um High Speed com
`bInterval` > 1). Compile o CH32 normal e com `make POLL=8k` (ou `.\build.ps1 -Poll8k`,
que gera o `...-8k.hex`). No 8k, o FS
continua a 1 kHz desde o C2; só o HS vai a 8 kHz.

**Esperado.** No `bInterval`, a linha `[poll]` diz `every 1000 us` para FS.
Com um HS de `bInterval` 4, o `bInterval` dá 1000 µs e o 8k dá 125 µs, e a
latência média no 8k deve cair perto de meio período (~0,44 ms).

| Mouse | Modo | Linha `[poll]` | Mediana (µs) | p95 | p99 |
|---|---|---|---|---|---|
| | bInterval | | | | |
| | 8k | | | | |

## 4. Largura de PA2: a ISR cabe nos 125 µs com folga?

**Como.** Ponta do osciloscópio em PA2 (alterna a cada ISR de poll). Meça a
largura do pulso com o mouse parado, em movimento contínuo e clicando. Repita
com um mouse LS ou FS, onde a espera pelo IN é maior (C2).

**Esperado.** HS: bem abaixo de 125 µs, na casa de dezenas de µs no pior
caso. LS: até ~200 µs, mas a ISR roda só a cada 1 ms. Nenhum caso acima de
250 µs.

| Mouse / velocidade | Parado (µs) | Movendo (µs) | Clicando (µs) | Pior visto (µs) |
|---|---|---|---|---|
| mouse de 8 kHz, HS (24/12/2026) | — | — | — | larguras não anotadas; PA2 muda ao mexer e ao clicar, como esperado |
| | | | | |

## 5. Atraso de PA2 até PA0 e até PA1 (calibração do absoluto)

O PA2 sobe no início de cada ISR de poll e desce no fim. Então o atraso
"início da ISR → borda de saída" é a distância entre a subida de PA2 e a
subida de PA0 (clique) ou de PA1 (movimento) na mesma ISR.

**Como (com o Pico, já que o osciloscópio tem 1 canal).** Ligue PA2 → GP2 (T0)
e PA0 → GP3 (T1_CLICK), com o T0 de verdade desconectado. No app: T0 sem pull
e borda de subida, holdoff = 0, repouso = 0, silêncio = 0. Clique algumas
centenas de vezes. Repita com PA1 → GP4 e o eixo de movimento.

Cada ISR gera um T0, e o T0 seguinte descarta o anterior (DROPPED). A amostra
válida é a da última ISR antes da borda, a que gerou o clique. **Custo:** um
frame DROPPED por ISR, 1000/s com um mouse a 1 kHz e 8000/s a 8 kHz. Prefira
um mouse a 1 kHz. Se o log do app ficar lento, ou se `ring_ovf` subir no
STAT, o método não serve para aquele mouse. Esse procedimento ainda não foi
testado. A alternativa é um osciloscópio de 2 canais (disparo em PA2,
medição até PA0).

**Esperado.** Alguns µs, quase constantes: é o custo fixo entre a ISR receber
o report e a borda sair. É esse valor que se subtrai para ter o absoluto.

| Caminho | Mediana | mín | máx | n | Mouse / polling |
|---|---|---|---|---|---|
| PA2 → PA0 (clique) | | | | | |
| PA2 → PA1 (movimento) | | | | | |

## 6. Mouse Low Speed e Full Speed (C2)

**Como.** Ligue um mouse antigo Low Speed (1,5 Mbps) e um Full Speed. Confira
no log a velocidade, o período e o `layout`; meça 500 cliques e um pouco de
movimento.

**Esperado.** Os dois enumeram, medem clique e movimento, e não aparecem erros
de transferência em série no log (antes do C2, os polls LS eram abortados aos
32 µs). Se o log mostrar `!!! WARNING: GUESSED LAYOUT !!!`, anote o mouse: o
descritor dele não foi entendido (C4).

| Mouse | Velocidade no log | Período | Layout ok? | Mediana clique (µs) | Movimento ok? |
|---|---|---|---|---|---|
| | LS | | | | |
| | FS | | | | |

## 7. A contra A: o piso da comparação (D1)

**Como.** Um mouse só. Meça 500 cliques, tire o mouse do CH32 e recoloque,
ligue o CH32 de novo e meça mais 500. Repita até ter 5 sessões. Preencha o
campo Mouse igual nas 5. No app, compare a sessão 1 com cada uma das outras,
**sem** juntar sessões, e anote |B − A|. Depois aperte **Usar |B − A| como
piso** na maior delas.

**Esperado.** O veredito deve ser "empate" na maioria. Se não for, a montagem
desloca mais que o intervalo de uma sessão só, e é exatamente o caso que o
aviso de "uma sessão de cada lado" descreve. O maior |B − A| é o piso: entre
dois mouses, uma diferença menor que ele não quer dizer nada.

| Par | B − A (µs) | Intervalo 95% | Veredito |
|---|---|---|---|
| 1 × 2 | | | |
| 1 × 3 | | | |
| 1 × 4 | | | |
| 1 × 5 | | | |
| **piso escolhido** | | | |

## 8. As duas placas: Pico 2 (RP2350) e Pico (RP2040)

**Como.**
1. Grave em cada placa o `.uf2` dela (artefatos `medidor-rp2350` e
   `medidor-rp2040` do CI). Conecte cada uma ao app e anote o `#VER` e o
   `hz=` do STAT.
2. Com o **mesmo mouse, a mesma fita e o mesmo CH32**, meça 500 cliques com o
   Pico 2, troque só o medidor (os mesmos fios em GP2/GP3/GP4/GND) e meça
   500 com o Pico. Repita a troca 3 vezes.
3. Faça o item 7 (A contra A) também com o Pico, para ter o piso dele.

**Esperado.**
- `#VER medidor-rp2350 v2.4.0` com `hz=150000000`, e `#VER medidor-rp2040
  v2.4.0` com `hz=125000000`.
- As medianas das duas placas ficam a menos do piso uma da outra: o T0 e o T1
  são os mesmos, e só muda a resolução (13,3 ns contra 16 ns), que é muito
  menor que o espalhamento do mouse.
- Uma diferença sistemática maior que o piso entre as placas é um problema do
  medidor a investigar (fiação, sincronizador de entrada, clock), não do
  mouse.
- No Pico, o E5 vale igual (pull-down em GP3/GP4), mas o erratum E9 não existe
  no RP2040.

| Troca | Medidor | `#VER` | `hz=` | Mediana (µs) | p95 | n |
|---|---|---|---|---|---|---|
| 1 | Pico 2 | | | | | |
| 1 | Pico | | | | | |
| 2 | Pico 2 | | | | | |
| 2 | Pico | | | | | |
| 3 | Pico 2 | | | | | |
| 3 | Pico | | | | | |
| **piso A contra A (item 7)** | Pico 2: | | | Pico: | | |

## 9. Autoteste (F1)

**Como.** Jumpers GP6 → GP2 e GP7 → GP3, cada um com 1 kΩ, e o CH32
desligado do GP3. Conecte o app e aperte **Autoteste** (500 pares de 100 µs,
uns 3 s). Faça nas duas placas. Depois tire o jumper GP7 → GP3 e repita.

**Esperado.**
- Com os dois jumpers: `#SELFTEST ok n=500/500 esperado_ns=100000`, com
  `min_ns` e `max_ns` a no máximo 13 ns (Pico 2) ou 16 ns (Pico) de 100000.
- Sem o jumper do T1: `#SELFTEST falhou motivo=sem_t1`.
- Depois do autoteste, uma medição normal (com o CH32 de volta no GP3)
  funciona como antes, com os jumpers ainda no lugar.

| Placa | Jumpers | Linha `#SELFTEST` (copie) |
|---|---|---|
| Pico 2 | os dois | |
| Pico 2 | sem GP7 → GP3 | |
| Pico | os dois | |
| Pico | sem GP7 → GP3 | |

## 10. Detalhes do report pela UART (F3)

**Como.** Fio curto CH32 `PB10` → Pico `GP5`, junto de um GND. Grave o CH32
v1.2.0 e o medidor v2.4.0. O log do CH32 deve mostrar `Detail: USART3 TX on
PB10 at 3000000 bps`.
1. Meça 500 cliques e 500 amostras de movimento. Olhe `detalhes ok / perdidos`
   na tela e o `#DET` (botão STAT).
2. No movimento, confira no CSV que dx/dy batem com o movimento feito (devagar
   = valores pequenos, rápido = grandes).
3. Largura de PA2 (item 4) com e sem o fio: a ISR cresce ~1 µs.
4. Tire o fio no meio de uma medição: as amostras continuam; `lost` sobe.

**Esperado.** `ok` igual ao número de amostras e `lost = 0`, `bad = 0`, `gap =
0` em 8 kHz. Mediana da latência igual à de antes (o pacote não entra nela).

| Medida | Amostras | ok | lost | bad | gap | Mediana antes / depois (µs) |
|---|---|---|---|---|---|---|
| clique | | | | | | |
| movimento | | | | | | |

---

## 11. Duração do pressionamento (F4)

**Como.** Medidor v2.4.0, CH32 sem mudança. Fiação do clique (T0 no contato
da tecla ou do botão, GP3 no PA0). No app, preset "Tecla / botão" (modo h,
pull-up, borda de descida, holdoff 10 ms).
1. 100 toques curtos e 100 longos (~1 s). Cada um deve dar uma amostra.
2. Osciloscópio em T0 e PA0 num toque: `hold_t0` e `hold_t1` do app batem com
   as larguras na tela.
3. Segure uma tecla do teclado até a repetição automática: continua uma
   amostra só.
4. Acorde (duas teclas, solte uma e depois a outra): o `hold_t1` vai até a
   última soltar.
5. Segure mais que o "Pressionamento mais longo": TIMEOUT, e a próxima mede.
6. Modo c e modo m depois disso: as medianas de antes não mudam.

| Teste | Toques | Amostras | TIMEOUT | bounce | Mediana hold_t1 / hold_t0 / press / release |
|---|---|---|---|---|---|
| curtos | | | | | |
| longos | | | | | |

---

## Outros pontos da revisão para olhar na bancada

- **Comando `BTN` (C5).** Na CDC do CH32, `BTN 2` faz só o botão direito
  medir; com o botão esquerdo preso, um clique no direito ainda gera T1.
  `BTN any` volta ao padrão.
- **Fila de comandos do Pico (E3).** Mande `START` e `STOP` colados numa linha
  só (`START\nSTOP\n` pelo terminal): a medição deve terminar parada.
- **Pull-down em GP3/GP4 (E5).** Com o CH32 desligado, nenhum T1 deve
  aparecer em 1 minuto de `START`.
- **Prioridade da interrupção da CDC do CH32.** Não foi conferida. Se a
  largura de PA2 (item 4) variar muito com o terminal CDC aberto e
  recebendo log, a interrupção do USB device pode estar atrasando a ISR de
  poll.
