# Gamer Peripheral Latency Meter

**Measure peripheral latency on your own bench** — from the physical action
(`T0`) to the translator's output edge (`T1`), with ~13.3&nbsp;ns timer
resolution (@&nbsp;150&nbsp;MHz on the RP2350), using two cheap boards and any
browser tab.

A USB-HID "translator" (CH32V307, 8&nbsp;kHz polling) converts mouse/keyboard
reports into clean GPIO edges; a Raspberry Pi Pico 2 (RP2350) timestamps those
edges with PIO state machines; a zero-dependency WebSerial web app
(**10 languages**) drives and plots everything over USB CDC.

> 🌐 **Live app** — https://mrstuani.github.io/gamer-latency-meter/
> (WebSerial needs HTTPS — GitHub Pages already provides it.)
>
> 📦 **Prebuilt firmware** — [Releases](https://github.com/MrStuani/gamer-latency-meter/releases):
> `pico2-medidor-latency-rp2350.uf2` (Pico 2) or `pico-medidor-latency-rp2040.uf2`
> (original Pico), drag & drop, see [Pico 2 and Pico](#pico-2-and-pico-rp2040), and
> `ch32v307-usbhid-latency.hex`/`.bin` (v1.0.1+, flash with WCH-LinkE).

<p align="center">
  <img src="docs/img/setup.jpg" alt="Full setup: CH32V307 + Pico 2 measuring the latency of a gaming mouse" width="700">
  <br>
  <sub>Measurement rig: CH32V307 (translator) + Pico 2 (timestamper) + mouse under test</sub>
</p>

---

## What this measures — and what it doesn't

The rig timestamps two edges and subtracts them. What sits between those edges
is the part that matters when you compare numbers with other tools:

| | Detail |
|---|---|
| ✅ **Inside the measurement** | `T0` → `T1` edge delta, quantized to 2 PIO cycles (**~13.3&nbsp;ns @ 150&nbsp;MHz**) |
| ⚠️ **Partly inside** | The translator's own latency: ~1&nbsp;µs systematic by design (the `PA1` pulse rises 1 timer tick after the ISR starts TIM2; not yet measured on a scope) plus **≤ ~125&nbsp;µs** of poll quantization at 8&nbsp;kHz (mean ~62&nbsp;µs) |
| ❌ **Outside** | The OS/game input stack, USB enumeration, whatever the app does after it sees the report |

So a number from this tool is *"action to translator GPIO"*, not *"action to
pixel"*. Treat the ~13.3&nbsp;ns as the **resolution of the timestamp**, never
as an error budget: the input tolerance is dominated by the 8&nbsp;kHz polling
above, so a single sample is only meaningful to tens–hundreds of&nbsp;µs.
Presenting a result as "8&nbsp;ns accurate" would not be defensible, and neither
is presenting it as pixel latency.

**Calibrating the translator's offset** — the ~1&nbsp;µs design offset is not a
bug, it is the systematic latency of the motion pulse by design (earlier
firmware used ~10&nbsp;µs; the value on your board is whatever the scope
shows). To remove it
from your own numbers:

1. Probe `PA2` (high while the poll ISR runs) and the `T1` pin on a scope, and
   measure how long after the `PA2` rising edge `PA1` rises — that is your
   translator offset, per board: the ISR's USB IN transfer and decode plus the
   ~1&nbsp;µs timer tick (see the [scope previews](#what-a-scope-should-show-previews)).
2. Subtract it from the motion-axis results, and add back the poll
   quantization (±~125&nbsp;µs) as an uncertainty term.
3. A "click to pulse" measurement on the scope should match what the app reports
   within one poll period; if it does not, suspect the `T0` wiring first
   (see [Measuring the motion axis](#measuring-the-motion-axis-t1_motion) for
   which physical edge you are actually capturing).

The firmware **never overclocks** the board: it reads the real clock with
`clock_get_hz(clk_sys)` and reports it in the `STAT` line (`hz=...`) so you can
confirm it on your own unit. Full details in
[`docs/protocol.md`](docs/protocol.md).

## Why this exists

Mouse/keyboard latency is normally quoted as "switch debounce + report rate",
but the numbers that actually matter are the ones you can *verify on your own
bench*. This rig closes the loop:

| Block | Board | Job |
|-------|-------|-----|
| ① "translator" | CH32V307 | USB-HS host, polls the peripheral at 8&nbsp;kHz, emits `T1_CLICK` (level) / `T1_MOTION` (pulse) on GPIO |
| ② timing tool | Pico 2 (RP2350) | PIO ×3 SMs timestamp the edges on the same timebase, computes **T1 − T0** |
| ③ ground truth | your bench | `T0` rewired by you — switch, photodiode+comparator, your robotic finger |

```
┌─────────────┐   T0   ┌──────────────────┐  USB-CDC  ┌──────────┐
│ physical/user│ ─────►│  Pico 2 (RP2350) │ ◄───────► │   web    │
│  "translator"│        │  PIO 3×SM (FIFO) │  WebSerial│   app    │
│  CH32V307    │ T1 ───►│  v2 packets      │ ────────► │ (this    │
│  USB-HID 8kHz│        │  (COBS + CRC16)  │           │  repo)   │
└─────────────┘        └──────────────────┘           └──────────┘
```

**Resolution** — all three SMs count down from the same armed value (lockstep):
2 PIO-clock-cycles per tick → **~13.3&nbsp;ns @ 150&nbsp;MHz**, the RP2350's
default system clock on the Pico&nbsp;2. The firmware **never overclocks** the
board: it reads the real clock with `clock_get_hz(clk_sys)` and reports it in
the `STAT` line (`hz=...`) so you can confirm it on your own unit. Full details
in [`docs/protocol.md`](docs/protocol.md).

## Repo layout

```
.
├── index.html / style.css / i18n.js            → WebSerial app (root = GitHub Pages)
├── session.js / serial.js / parser.js          → app: measurement state, serial port + commands, stream parser
├── charts.js / app.js                          → app: charts, UI + init (classic scripts, no ES modules)
├── report.js                                  → report generator (txt / md / csv / json)
├── compare.js                                 → A vs B: 95% interval of the median difference (bootstrap)
├── tests/                                     → node tests (+ gcc for the C modules)
├── .github/workflows/ci.yml                   → CI: tests + RP2350 build
├── firmware-ch32v307/                          → USB-HID 8kHz host → GPIO "translator"
├── firmware-rp2350/                            → Pico 2 edge-timestamper + protocol
├── LICENSE / NOTICE                            → MIT (first-party) + WCH carve-out
└── docs/
    ├── protocol.md                             → protocol & architecture spec
    ├── proposta-sof-modo-pc.md                 → proposal: polling phase (SOF) and a "like a PC" mode
    └── img/                                    → README photos and wiring diagram
```

## Web app

- Vanilla JS, **no dependencies, no build step** — works from `file://`, `localhost`, or any static host.
- **WebSerial** to speak CDC at 115200&nbsp;8-N-1 with the meter.
- **Multilingual UI (10 languages):** English · Português (BR) · Español · Français · Deutsch · Italiano · 中文 · 日本語 · 한국어 · Русский — auto-detected from your browser or the header selector.
- Live scatter + histogram, real-time stats (avg / min-max / **median · p95 · p99** / std / timeouts / drops).
- **Sessions:** every START keeps the previous measurement (samples, counters, confirmed config) in memory, up to 20. Name them (e.g. *Mouse A*, *Mouse B*) and compare two side by side — min / median / mean / p95 / p99 / max / std and the B − A difference. Saved sessions are also kept in the browser (IndexedDB) and come back when the page reopens; if the browser does not allow it (private mode, blocked storage) the app says so and keeps them only while the page is open. **Export session** / **Export all** write JSON (one `report@2`, or a `sessions@1` file with a list of them) and **Import JSON** reads them back, plus older `report@1` files; every imported field is checked and a report with anything unexpected is refused whole. The report carries the session name.
- **Is the difference real?** Under the comparison the app gives the median B − A with a 95% interval (bootstrap, fixed seed: the same data always gives the same answer) and a verdict: *A is faster*, *B is faster* or *tie* when the interval includes zero. Re-plugging the board or the mouse shifts every result a little, so one session per mouse cannot tell a real difference from a setup shift: measure each mouse in several sessions (re-plug in between), fill in the **Mouse** field and tick *join sessions of the same mouse*. The bootstrap then draws whole sessions first and clicks inside them. With fewer than 10 sessions a side the interval is a little too narrow (~90% instead of 95% with 5). For a **floor**, measure the same mouse twice, compare the two and press *use |B − A| as floor*: smaller differences count as a tie.
- **Human-readable reports** in `.txt`, `.md`, `.csv` and `.json` — see below.

> ⚠️ WebSerial requires **Chrome or Edge (desktop)** and a secure context
> (HTTPS or `localhost`). Mobile browsers won't work. A warning is shown in-app otherwise.

**Hosting it on GitHub Pages:** the app is the repository root, so no build is
needed. In the repository's *Settings → Pages*, pick *Deploy from a branch*,
branch `main`, folder `/ (root)`. The site goes live at
`https://<user>.github.io/<repo>/` within a few minutes.

## Latency report

The export answers one question in a form you can read or paste: **how long did
the mouse take?** Both axes (CLICK and MOTION) always get their own section, and
the numbers are in **µs below 1&nbsp;ms, ms above** — no raw PIO counters, no
nanoseconds.

Each report carries the run context (date, firmware string from `#VER`, clock and
the resulting resolution, the active config, elapsed time, and how many
timeouts/drops/order/stray events were discarded), the statistics **min · median ·
mean · p95 · p99 · max · std deviation**, a **distribution histogram**, and the
**20 worst samples** with their sequence numbers.

| Format | What it is for |
|---|---|
| `latency_*.txt` | Read it, paste it into an issue/forum. ASCII histogram, boxed sections. |
| `latency_*.md` | Same numbers as Markdown tables, ready for a GitHub issue. |
| `latency_*.csv` | One block per axis: metadata on `#` lines, then a data block with `"sample","seq","latency_us"` (or `latency_ms` — the unit is chosen per axis from its median and stated in the metadata). UTF-8 BOM so Excel reads it. |
| `latency_*.json` | Machine-readable: `schema: gamer-latency-meter/report@2`, `stats` in exact nanoseconds, plus a `display` object with the same values pre-formatted, and `meta`: what was measured (mouse, its firmware, polling rate, switch mode, where T0 was taken, translator firmware/mode, a note), filled in under **Sessions**. `report@2` is `report@1` plus `meta`. |

The filename prefix follows the UI language (`latency_…` / `latencia_…`).

Notes on the choices:

- The distribution is binned up to **p99** so a single 3&nbsp;ms outlier can't
  flatten the rest of the histogram — everything above p99 lands in the last
  bin, labelled `≥ x`.
- **The CSV data schema is fixed English** (`sample`, `seq`, `latency_us`), so
  two people exporting from different UI languages still produce identical
  columns. Only the human-readable parts vary: the `#` metadata lines, `.txt`
  and `.md` are fully localized. The JSON keys are English for the same reason.
- **Numbers follow the UI language in prose, not in data.** `Intl.NumberFormat`
  gives `1,08 ms` to a pt-BR reader and `1.08 ms` to everyone else, but the CSV
  data column and the JSON numeric fields always use a dot, and no thousands
  separator is ever added — `10.000 amostras` pasted into an international forum
  reads as ten point zero.
- The raw `t0_ts`/`t1_ts` counters are gone from the exports: `lat_ns` already
  carries the result, and the clock (`hz=`) is in the header if you want to
  re-derive anything.

The report generator is pure and lives in [`report.js`](report.js) (`Report.build`);
the tests run in Node with no dependencies:

```bash
node tests/report.test.mjs      # units, percentiles, locale, the 4 formats
node tests/i18n.test.mjs        # key parity across the 10 languages, every key in use exists
node tests/app.smoke.mjs        # the app scripts in a fake DOM: frames -> stats -> export, START/STOP/RESET
node tests/hid_parser.test.mjs  # CH32 HID descriptor parser, built with the host gcc
node tests/measure.test.mjs     # RP2350 T0->T1 pairing and CONF parsing, built with the host gcc
node tests/proto.test.mjs       # RP2350 protocol v2 packets (COBS + CRC16), built with the host gcc
node tests/report.test.mjs --write   # writes tests/out.{txt,md,csv,json} to eyeball
```

The same tests, plus a build of the RP2350 firmware, run on every push and pull
request (GitHub Actions, `.github/workflows/ci.yml`).

## Wiring (Pico 2 or Pico)

<p align="center">
  <img src="docs/img/perfboard.jpg" alt="Perfboard build: Pico 2 and CH32V307 connected with jumper wires" width="600">
  <br>
  <sub>Perfboard build: Pico 2 (red) and CH32V307 (black)</sub>
</p>
<p align="center">
  <img src="docs/img/wiring.png" alt="Wiring diagram: CH32V307 translator to Pico 2 meter" width="800">
</p>

| Pico 2 / Pico pin | Signal | Connects to |
|---|---|---|
| `GP2` (pin 4) | `T0` — physical action (switch / photodiode+comparator) | your ground truth |
| `GP3` (pin 5) | `T1_CLICK` — click level from CH32V307 `PA0` | translator |
| `GP4` (pin 6) | `T1_MOTION` — motion pulse from CH32V307 `PA1` (TIM2 one-shot) | translator |
| `GP5` (pin 7) | report detail, UART 3&nbsp;Mbps from CH32V307 `PB10` (optional) | translator |
| GND (pin 3 or 8) | common ground | both boards |

Signals are **3.3&nbsp;V** — never apply 5&nbsp;V to the pins. The in-app pinout
diagram (all languages) shows every step.

**T1 inputs with the CH32 off.** `GP3`/`GP4` have a weak internal pull-down,
so with the CH32 unpowered, in reset or unplugged they read low instead of
floating (noise there would count as T1 edges). With the CH32 running nothing
changes: its outputs are push-pull. On RP2350 A2 chips, erratum E9 can keep a
pin near 2&nbsp;V after it was driven high and the driver went away (the
internal pull-down is too weak to pull it back): the line then sits still, with
no false edges, but at a wrong level. If you unplug the CH32 while the Pico
stays on, add an external pull-down on `GP3`/`GP4` (a few kΩ; check the
erratum in the RP2350 datasheet for the value) or re-plug the Pico.

### Self-test (meter firmware v2.2.0+)

The **Self-test** button makes the Pico check itself: it generates 500 T0 → T1
pairs with an exact 100&nbsp;µs delay on `GP6`/`GP7` (PIO1) and measures them
through the normal path. Wire `GP6` → `GP2` and `GP7` → `GP3`, each through a
1&nbsp;kΩ resistor, and disconnect the CH32 from `GP3` while it runs. Outside the
self-test `GP6`/`GP7` are inputs, so the jumpers can stay. The result (pass,
or the reason and where to look) goes to the event log. It covers the clock,
the PIO, the input synchronizer and the pairing; not the CH32 nor the physical
T0. Compiles and passes the PC tests; not yet validated on hardware.

### Report detail: dx, dy and buttons (CH32 v1.2.0+, meter v2.3.0+)

With one more wire, CH32V307 `PB10` → Pico `GP5` (short, next to a GND wire),
the translator sends one 16-byte packet per mouse report over USART3 at
3&nbsp;Mbps (DMA, about 1&nbsp;µs of the poll ISR). The meter ties each packet to the
T1 edge it belongs to and passes dx, dy and the buttons to the app, which
stores them with the sample, exports them (CSV columns, JSON `report@3`) and
can filter the motion statistics by report size (max(|dx|, |dy|)). The
latency is still the PA0/PA1 edge: the packet carries content only, and a
lost packet costs the detail, never the sample. Without the wire everything
works as before. Compiles and passes the PC tests; not yet validated on
hardware.

### Key / button hold duration (meter v2.4.0+)

Mode **h** measures how long a key or mouse button is held, on the physical
side (`T0`, both edges) and on the side the PC sees (`T1_CLICK`, the CH32
click output, high while any button or key is held). Same wiring as the
click test; `GP4` is not used. Each press and release gives one sample with
four numbers: **reported hold** (`T1` rise to fall, the main one),
**physical hold** (`T0` press to release), **press latency** and **release
latency** (negative when `T1` falls before `T0`). The app shows the metric
you pick, exports all four (one CSV block each, JSON `axes.hold`) and
compares sessions by any of them. Use the "Key / button hold" preset: the
holdoff debounces `T0` on both edges, so the click's 200&nbsp;ms would cut short
taps. The hold is of the "any key" signal: in a chord it lasts until the
last key is released, auto-repeat makes no new sample, and the keyboard's
own scan and debounce are inside the measurement. The CH32 firmware is
unchanged. Compiles and passes the PC tests; not yet validated on hardware.

### Measuring the motion axis (T1_MOTION)

The translator's `PA1` motion pulse is generated from the **USB-HID data the PC
receives**, so this path works with **any** mouse. If you instead want to
capture the mouse **optical sensor's own motion output** (the pulse the sensor
raises when it detects displacement), that works **only on mice whose sensor
exposes that pin** — most don't. To find it you need either the **sensor
datasheet** (the pin is often called `MOT` / `MO` / `MOTION` — exact name varies
by sensor family) or an **oscilloscope**: probe the sensor's pads while moving
the mouse until you see the pulse train.

### What a scope should show (previews)

> These are **animated previews of the expected traces**, drawn from the
> firmware's logic — **not captures**. Timings marked "design" or left as a
> label (USB IN + parse, ISR width) are what you measure on your own board.

**1 — One probe on `PA2`: the 8&nbsp;kHz poll.** `PA2` goes high when the
CH32's poll ISR starts and low when it ends. The period must read
**125&nbsp;µs (8&nbsp;kHz)**; the pulse width is how long that poll's ISR took
and changes from poll to poll. A single-channel scope is enough here.

<p align="center"><img src="docs/scope/scope-pa2-poll.svg" alt="Preview: PA2 pulses every 125 µs, width = ISR time" width="760"></p>

**2 — `PA2` + `PA1`: the motion offset.** Move the mouse and trigger on `PA1`.
From the `PA2` rising edge (A) to the `PA1` rising edge (B) you see the ISR's
USB IN transfer and decode, then **1 timer tick (~1&nbsp;µs by design)** before
the 10&nbsp;µs pulse. The dashed ghost is the older firmware (10 ticks,
~10&nbsp;µs). This B−A is the per-board offset from
[What this measures](#what-this-measures--and-what-it-doesnt). Needs two
channels (or a logic analyzer).

<p align="center"><img src="docs/scope/scope-motion-offset.svg" alt="Preview: PA2 rising, then PA1 rising after USB IN + parse + 1 tick, 10 µs wide" width="760"></p>

**3 — `T0` + `T1_CLICK` (+ `PA2`): one click end to end.** Trigger on the `T0`
falling edge. `T1_CLICK` (`PA0` → `GP3`) rises on one of the CH32's polls, so
with persistence the rising edges land on a 125&nbsp;µs grid. The Δt between
the two cursors is the sample the app reports for that click.

<p align="center"><img src="docs/scope/scope-click-chain.svg" alt="Preview: T0 falls, T1_CLICK rises ~2.3 ms later on a poll, several clicks overlaid" width="760"></p>

**4 — Where `T0` sits: a metal contact on conductive tape.** The
striker touching the tape on the button is a metal contact, so `GP2` drops as cleanly
as a switch would (a short contact bounce, ignored by the holdoff). But it
drops at the **start** of the stroke: the mouse's own switch only closes after
the striker has pushed the button through its travel. The app's Δt is
therefore *stroke + mouse*; probing the switch leg instead (or as a second
channel) splits the two.

<p align="center"><img src="docs/scope/scope-t0-edge.svg" alt="Preview: T0 drops when the striker touches the tape; the mouse switch closes after the stroke; T1_CLICK rises on a poll" width="760"></p>

## Building the firmware

### CH32V307 translator (`firmware-ch32v307/`)

RISC-V `rv32imac`, bare-metal USB-HS host (no RTOS). Requires the WCH RISC-V
GCC that ships with MounRiver Studio (`riscv-none-embed-gcc`; a stock RISC-V GCC
does not know the `WCH-Interrupt-fast` interrupt attribute). Point
`WCH_TOOLCHAIN` at its `RISC-V Embedded GCC` folder, or put its `bin` on the
`PATH`:

```powershell
$env:WCH_TOOLCHAIN = "C:\MounRiver_Studio2\resources\app\resources\win32\components\WCH\Toolchain\RISC-V Embedded GCC"
.\build.ps1                         # or: .\build.ps1 -Toolchain "<folder>"
make WCH_TOOLCHAIN="<folder>"       # same build with GNU make
```

**Compile check with a stock GCC** (what CI does, with the xPack
`riscv-none-embed-gcc` 8.3.0-2.3): `make STOCK=1` or `.\build.ps1 -Stock`.
The handlers then use the standard `interrupt("machine")` instead of the WCH
attribute (`src/wch_irq.h`). That build catches compile errors; **do not flash
it** — the official binary is the WCH/MounRiver one. Every build passes
`-Werror=attributes`, so a stock GCC without `STOCK=1` stops with an error
instead of ignoring the WCH attribute and producing broken interrupt handlers.

**In MounRiver Studio 2:** *File → Open Project* (or *Load Project*) and pick
`firmware-ch32v307/` (it holds `.project`/`.cproject`). Build with the hammer;
the output is `firmware-ch32v307/obj/ch32v307-usbhid-latency.hex`, and the
download button flashes it through the WCH-LinkE. The project has the same
sources, include paths and defines (`CH32V30x_D8C`, `CDC_PRINT`) as
`build.ps1`, at `-O2`. It keeps the WCH template's code generation
(`-march=rv32imacxw`, the WCH compressed-instruction extension), so its image
is a few hundred bytes smaller than the script's but runs the same code.

Outputs `ch32v307-usbhid-latency.hex` / `.bin`. Flash with the WCH-LinkE.
`PA0` = click, `PA1` = motion pulse (100% hardware via TIM2, 1 µs timer
prescaler; the pulse rises 1 tick, ~1&nbsp;µs, after the ISR starts the timer, and is 10&nbsp;µs wide).
HID polling follows the device's `bInterval`, like a PC: 8&nbsp;kHz for a
high-speed mouse with `bInterval=1`, 1&nbsp;kHz for a full-speed one. The poll
goes out ~10&nbsp;µs after the USB SOF, so its phase no longer changes at every
boot. Build with `make POLL=8k` (or `.\build.ps1 -Poll8k`; the output is
`ch32v307-usbhid-latency-8k.hex`) to poll every high-speed device at 8&nbsp;kHz
as before; full- and low-speed devices stay at 1&nbsp;kHz (a low-speed IN takes
~116&nbsp;µs and would not fit in 125&nbsp;µs).
The boot log says which one is running: `[poll] locked to SOF ...`, or a warning
if the SOF could not be used. **Not validated on a bench yet.**

**Which button is measured.** By default any button that goes from released
to pressed raises `PA0`, and `PA0` falls when that button is released: a
button that is stuck or held no longer hides a click on another one once it
is let go (a button pressed while `PA0` is already high cannot make a new
edge, so it is not measured). To measure one button only, type on the CH32's
CDC port `BTN 1` … `BTN 8`; `BTN any` goes back to the default. The answer is
`[btn] measuring ...`. The choice lasts until the CH32 is reset.

> **Which chip exactly?** The firmware targets the **CH32V30x_D8C** line at
> **144&nbsp;MHz** (`SYSCLK_FREQ_144MHz_HSE` in `src/system_ch32v30x.c`; the
> boot log prints the real value as `Clk:`) — the same EVT support chain,
> startup and peripheral set (USB-HS host, TIM2/TIM3, GPIO) is shared by the
> **CH32V307** and the **CH32V305**, so either part works and the prebuilt
> `.hex`/`.bin` runs on both. Variants only differ in flash/RAM size and
> package/pin count (handled by the linker script), not in the blocks this
> firmware uses. Confirm your exact part by the chip marking (`CH32V307…` vs
> `CH32V305…`). The GPIO of this line is **5&nbsp;V-tolerant** on most I/O
> (the `FT` marks in the WCH datasheet) — handy if your `T0` source is 5&nbsp;V
> logic — but the outputs this firmware drives (`PA0`/`PA1`/`PA2`) are
> **3.3&nbsp;V** levels, so keep everything ≤ 3.3&nbsp;V when wiring the
> Pico&nbsp;2.

### Measured latency & the ~1&nbsp;µs offset

The motion (T1_MOTION) rising edge fires ~1&nbsp;µs **after** the firmware
actually sees movement: the ISR starts TIM2 and the output rises one timer
tick (1&nbsp;µs prescaler) later — one tick is the minimum, since a compare of
0 would leave the pin idling high. On top of it comes a one-poll-period
quantization (≤ ~125&nbsp;µs at 8&nbsp;kHz). Earlier firmware used 10 ticks
(~10&nbsp;µs). The ~1&nbsp;µs is the design value and has **not been measured
on a scope yet**; it is the systematic latency of the motion pulse — see
[What this measures](#what-this-measures--and-what-it-doesnt) at the top for the
full accounting and the calibration procedure.

> ⚠️ **The CH32 side is not a constant, either.** Running the CH32 at a fixed
> 144&nbsp;MHz does **not** guarantee a fixed interrupt-to-GPIO latency: the full
> path (report → USB → ISR → TIM2 → GPIO → Pico PIO) has to be verified
> physically on your bench (oscilloscope; the translator's `PA2` is high while
> the ISR runs, so its width shows the ISR budget). Expect the spread you see, not the nominal 1&nbsp;µs.

### HID decode behavior

The translator mirrors what a PC actually receives, so latency measured on
the scope matches what software on a desktop would see:

- **Report format wins over Boot.** The peripheral's HID report descriptor is
  read (with up to 4 retries) and bit-level button/X/Y offsets are decoded from
  it. Mice are **never** switched to Boot protocol (`SET_PROTOCOL(Boot)`):
  some devices "fake-ACK" it and degrade to a garbage boot stream the host
  cannot recover. A few devices with a failing descriptor read fall back to an
  empirical report layout and the Report ID is then confirmed live from the
  frames (`byte0` constant across frames).
- **Primary report only.** Auxiliary reports (wheel/vendor, different Report ID)
  are ignored so they cannot corrupt click/motion state — same intent as a PC
  merging them, but only the meaningful report drives the GPIO.
- **Click arming.** A button that is already down when the mouse enumerates
  only counts after it is released once, so a plug-in burst or a device that
  reports junk while the host enumerates can never produce a spurious click.
- **Plug-in window.** For the first ~50&nbsp;ms after enumeration, both click
  and motion are suppressed during the device's own "settle/handshake" burst;
  genuine movement reported by the device afterwards is passed through.

### RP2350 meter (`firmware-rp2350/`)

Standard Pico SDK (C11, `PICO_BOARD=pico2`). Build with the SDK:

```bash
cmake -B build -DPICO_BOARD=pico2 -DPICO_PLATFORM=rp2350-arm-s -DPICO_SDK_PATH=/path/to/pico-sdk
cmake --build build
```

Console is USB CDC (TinyUSB), UART disabled. Drop the resulting `.uf2` on the
Pico 2 and it shows up as a serial port for the web app.

#### Pico 2 and Pico (RP2040)

The meter runs on both boards from the same code. Build for the original Pico
with `-DPICO_BOARD=pico` (and no `PICO_PLATFORM`):

```bash
cmake -B build-pico -DPICO_BOARD=pico -DPICO_SDK_PATH=/path/to/pico-sdk
cmake --build build-pico
```

CI builds both and keeps each `.uf2` as an artifact (`medidor-rp2350`,
`medidor-rp2040`). A `.uf2` only runs on the chip it was built for, so flash the
one that matches the board; `#VER` says which one is running
(`medidor-rp2350 …` or `medidor-rp2040 …`).

| | Pico 2 (RP2350) | Pico (RP2040) |
|---|---|---|
| Clock | 150&nbsp;MHz | 125&nbsp;MHz |
| One timestamp count | ~13.3&nbsp;ns | 16&nbsp;ns |
| PIO counter wraps every | ~57&nbsp;s | ~69&nbsp;s |
| Pins and pinout | GP2/GP3/GP4, pins 4/5/6, GND 3 or 8 | the same |
| Erratum E9 (pull-down) | affects A2 chips (see Wiring) | does not apply |

Holdoff, timeout and the ns conversion use the clock the board reports, and the
app reads it from `#STAT` (`hz=`), so the numbers mean the same on both. The two
boards are two different instruments, though: compare mice measured with the same
meter, and if you swap meters, measure the A-vs-A floor again
([docs/bancada.md](docs/bancada.md)). The RP2040 build compiles without warnings
and its pairing is tested on a PC at 125&nbsp;MHz; it has **not been validated
on a board** yet.

## Serial protocol

Lines from host: `CONF <t0pull> <edge> <c|m|h> <holdoff_us> <timeout_us> [<rest_us> <quiet_us> [<hold_timeout_us>]]`,
`START`, `STOP`, `STAT`, `VERSION`, `RESET`. Device replies with `#`-prefixed
text and **20-byte measurement frames** (measure / timeout / order / dropped;
40-byte hold frames in mode h),
each one in a protocol-v2 packet (COBS + CRC16, `0x00`-terminated) so a lost
byte costs one packet instead of the stream's alignment. The app needs Pico
firmware **v2.0.0** or later and says so if it finds an older one.
Spec: [`docs/protocol.md`](docs/protocol.md).

Besides the holdoff, two rules keep a measurement from pairing the wrong
edges (both default to 5&nbsp;ms, set them in the app, 0 turns them off):
**T0 rest** — `T0` has to sit at its rest level for `rest_us` before it
re-arms, so a switch bouncing on *release* does not start a new
measurement; **T1 quiet** — a `T0` that comes less than `quiet_us` after a
`T1` of the tested axis is reported as ORDER instead of pairing with a pulse
from an earlier movement (continuous motion).

**Stop after N samples** (app only, not sent to the meter): the app sends
`STOP` by itself when the tested axis has N valid samples, and keeps exactly
N even if more frames arrive in the same read. The samples tile shows
`n / N`. 0 means no limit.

## Cost vs a commercial USB analyzer

A purpose-built USB protocol analyzer (e.g. the Beagle&nbsp;USB&nbsp;480) answers
the same class of question — USB traffic, timing and end-to-end latency of a
peripheral — for literally **hundreds of US dollars**. This rig (CH32V307 +
Pico&nbsp;2 + WCH-LinkE + a few jumper wires) covers that same measurement for
the price of **a few dollars**, and unlike the single-purpose analyzer it also
timestamps the *physical* side (`T0`), which a USB-only analyzer cannot see. It
is not a replacement for deep protocol-decode tools; it is a far cheaper way to
get trusted click/XY → report latency numbers on your own bench.

## License

This project's own code — web app, RP2350 firmware, the CH32V307 application
(`firmware-ch32v307/src/main.c`, `src/hid_report_parser.*` and the build
scripts), tests and docs — is [MIT](LICENSE) © 2026 MrStuani.

The rest of `firmware-ch32v307/` (`EVT_Support/`, `USB_Host/`, `USB_Device/`
and the startup/interrupt files in `src/`) comes from WCH's official
`CH32V307EVT.ZIP`. Most of it is unmodified; some files were adapted for this
firmware. **None of it is covered by the MIT grant and WCH states no license
for it.** [NOTICE](NOTICE) lists each file as unmodified or modified, with
what changed.
