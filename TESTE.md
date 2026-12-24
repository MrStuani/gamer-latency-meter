# Correções para testar

| # | Correção | Onde |
|---|---|---|
| 1 | Consulta travada no SOF do USB, ~10 µs depois dele | CH32 |
| 2 | Consulta no ritmo do `bInterval`, como um PC | CH32 |
| 3 | Clique não some mais quando o contador dá a volta (57 s) | Pico |

Nada disto rodou em placa. Os testes de PC e a simulação passaram.

## Arquivos em `pronto/`

- `ch32-bInterval.hex`: correções 1 e 2. Comece por este.
- `ch32-8k.hex`: só a correção 1; consulta tudo a 8 kHz, como antes.
- `medidor-pico2.uf2` e `medidor-pico-rp2040.uf2`: correção 3 (v2.0.1).

Os .hex foram gerados com o GCC 8 comum, trocando `WCH-Interrupt-fast` por
`machine`. A interrupção fica um pouco mais longa que na versão do MounRiver.
Para medir a sério, compile você mesmo o projeto no MounRiver (o código-fonte
mantém o atributo original).

## Teste 1: o SOF aparece?

Abra a porta serial do CH32 e ligue o mouse. O esperado:

    [poll] locked to SOF (HS, 125us), mode=bInterval bInterval=1 -> every 125 us

Se vier `warn: SOF not usable`, o chip não dá esse sinal no modo host: a
correção 1 não está valendo. Anote os três números entre parênteses.

## Teste 2: a média parou de mudar entre boots?

Mesmo mouse, mesma montagem, 5 religadas do CH32, 500 cliques em cada.
Faça com o firmware antigo e com `ch32-8k.hex`. Compare as 5 médias: no antigo
elas podem se espalhar até ~125 µs; no novo devem ficar juntas.
Se já ficavam juntas no antigo, esse mouse não é sincronizado ao SOF.

## Teste 3: mouse de 1 kHz

Compare `ch32-8k.hex` com `ch32-bInterval.hex`. O segundo deve dar uma latência
maior, em algumas centenas de µs: é o que um PC veria. Num mouse de 8 kHz os
dois devem dar o mesmo.

## Teste 4: clique depois de 57 s

Difícil de acertar com a mão (a janela é de 0,2 s). Já está coberto em
`tests/measure.test.c`; na bancada basta conferir que o uso normal não mudou.

## Atenção

Não misture medidas antigas e novas na mesma comparação: a fase e o ritmo da
consulta mudaram.
