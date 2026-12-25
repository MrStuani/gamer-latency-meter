# Proposta: fase do polling (SOF) e modo "como no PC"

Status: **implementado para teste, sem validação de bancada** (`src/poll_sched.c`
e `Poll_Sync` em `src/main.c`): o TIM3 é alinhado ao SOF e a consulta segue o
`bInterval`. Se o SOF não aparecer, o firmware avisa no log e volta à fase livre.

Texto original da proposta: os dois itens mudam o que o tradutor CH32
mede e só podem ser validados na bancada. Este documento descreve o problema,
as opções e o que medir antes de escolher uma.

## O que o firmware faz hoje

- O TIM3 gera uma interrupção a cada 125 µs (prescaler de 1 µs, `ARR = 124`).
  Em cada uma, a ISR faz uma transação IN no endpoint do mouse
  (`USBHSH_GetEndpData`) e, se veio dado novo, levanta `PA0`/`PA1`.
- O controlador USB-HS gera os SOF sozinho (`USBHS_UH_SOF_EN` em
  `R8_UHOST_CTRL`): a cada 125 µs em high-speed e a cada 1 ms em
  full/low-speed. O TIM3 não sabe nada desses SOF.
- O `bInterval` do endpoint é lido na enumeração (`InEndpInterval[0]`, impresso
  no log `OK: ... interval=`), mas não é usado: todo dispositivo é consultado a
  8 kHz.

## Problema 1: fase fixa a cada boot

O TIM3 (PLL do sistema) e o PHY USB-HS (PLL do USB) derivam do mesmo cristal
de 8 MHz, então não há deriva entre eles: a distância entre o SOF e a consulta
do TIM3 é **constante durante a sessão** e diferente a cada boot ou
reenumeração.

Muitos mouses de 8 kHz atualizam o relatório em sincronia com o SOF. Nesse
caso o atraso entre "o mouse tem dado novo" e "o tradutor pergunta" deixa de
ser um ruído uniforme de 0–125 µs e vira um **offset fixo, sorteado no boot**.
Duas sessões com o mesmo mouse podem ter médias diferentes em até ~125 µs, e
nenhuma delas é a média que um PC veria.

### Opção A: variar a fase (baixo risco)

A cada ~1 s, no laço principal (fora da ISR), somar ao `TIM3->CNT` um passo
pseudoaleatório de 0 a 124 µs (LFSR). Ao longo de uma medição de minutos a fase
percorre todo o período, e o erro de quantização volta a ser uniforme.

- Custo: um período de polling por segundo fica até 125 µs mais longo.
- Não depende de nenhum registrador USB além dos já usados.
- A média passa a ser reprodutível entre boots; a dispersão aumenta (é a
  dispersão real, que hoje está escondida).

### Opção B: sincronizar com o SOF (como um host de PC)

Disparar a consulta a partir da interrupção de SOF do host
(`USBHS_UIE_SOF_ACT` / `USBHS_UIF_HST_SOF` em `ch32v30x_usb.h`) em vez do
TIM3, com a transação IN num deslocamento fixo depois do SOF, como o xHCI faz.
O número do (micro)frame está em `R16_USB_FRAME_NO`
(`USBHS_SOF_FRAME_NUM`, `USBHS_MICRO_FRAME_NUM`).

- Reproduz a relação de fase que um PC tem com o mouse.
- Riscos: o manual de referência precisa confirmar que essa interrupção existe
  no modo host do USB-HS do CH32V307 (o header define os bits, mas o EVT não
  usa); a transação IN é bloqueante e não pode atravessar a fronteira do
  microframe; a ISR de SOF passa a ser o caminho crítico.

## Problema 2: tudo a 8 kHz

Um mouse de 1 kHz (full-speed, `bInterval = 1` → 1 ms) é consultado 8 vezes por
frame. Ele responde NAK a quase todas e entrega o dado na primeira consulta
depois de ter o relatório pronto: o tradutor vê o dado até ~875 µs antes do que
um PC, que só pergunta uma vez por frame. A latência medida fica menor que a
real para quem usa o mouse num PC.

### Modo "como no PC"

Consultar no período que o endpoint pede, como o host do PC:

| Velocidade | Período |
|---|---|
| high-speed | 2^(bInterval−1) microframes de 125 µs |
| full/low-speed | bInterval ms, arredondado para baixo à potência de 2 (como o xHCI) |

- Versão simples, sem SOF: um contador na ISR do TIM3 que só consulta a cada
  N interrupções. Fácil, mas a fase em relação ao frame continua arbitrária
  (precisa da opção A ou da B para fazer sentido).
- Versão completa: em cima da opção B, consultar só nos (micro)frames
  múltiplos do período.

### Registrar o modo no relatório

O app só conversa com o Pico, e o CH32 só fala com o Pico por pulsos de GPIO.
Caminhos possíveis:

1. **Campo manual no app** ("modo do tradutor: 8 kHz / PC"), gravado no
   relatório como os outros campos de configuração. Não exige protocolo novo,
   mas depende do usuário preencher certo.
2. **Comando no CDC de debug do CH32** (`MODE 8k` / `MODE pc`) e o modo
   impresso no log de boot. O relatório continua dependendo do campo manual.
3. **Sinal no fio**: o CH32 indicaria o modo num pino lido pelo Pico no
   `START`, e o Pico mandaria no `#ACK START`. Exige um fio a mais e mudança no
   protocolo (Fase 5).

Sugestão: começar pelo 1 + 2 e deixar o 3 para quando o protocolo v2 existir.

## O que medir na bancada antes de escolher

1. **Fase fixa existe?** Mesmo mouse, mesmo T0, 5 boots do CH32, 500 cliques
   cada. Se as médias diferem entre si mais que o erro padrão de cada uma, a
   fase fixa está afetando o resultado.
2. **Opção A resolve?** Repetir o teste 1 com a variação de fase. As médias
   devem convergir; a dispersão de cada sessão deve ficar perto de uniforme
   0–125 µs somada à do mouse.
3. **SOF visível?** No osciloscópio, com ponta diferencial em D+/D− do lado do
   mouse, os SOF de high-speed aparecem como rajadas a cada 125 µs. Medir a
   distância entre o SOF e a borda de `PA2` (início da ISR) em vários boots:
   deve ser constante dentro de um boot e mudar entre boots.
4. **Modo PC**: mouse de 1 kHz, comparar a média do modo 8 kHz com a do modo
   PC. A diferença esperada é de algumas centenas de µs; se for zero, o mouse
   não está usando o `bInterval` como imaginado.
