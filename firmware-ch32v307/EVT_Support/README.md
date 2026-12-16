# CH32V307 EVT package (WCH)

These files are **Nanjing WCH Microelectronics Co., Ltd**'s property, copied
from the official CH32V307 evaluation-kit archive so that `firmware-ch32v307/`
compiles out of the box. All of them are **unmodified** except
`Debug/debug.c`, which sends `printf` to the USB CDC port when the firmware is
built with `CDC_PRINT`.

They are **not** covered by this project's MIT license. The repository root
[`NOTICE`](../../NOTICE) lists every WCH file in `firmware-ch32v307/`, which
ones were modified and how.

| | |
|---|---|
| Upstream | <https://github.com/openwch/ch32v307> |
| Official archive | `CH32V307EVT.ZIP` (evaluation board description + reference application routines), linked from <https://www.wch-ic.com/products/CH32V307.html> |
| License | none stated by WCH; the upstream repository ships no `LICENSE` file |

## Replacing with your own copy

The unmodified files can be replaced by the same files from the official
`CH32V307EVT.ZIP` (`EVT/EXAM/SRC/...`), at the same paths. Keep this
`Debug/debug.c`, or re-apply its `CDC_PRINT` branch, or the debug log goes to
the UART instead of USB.

`../USB_Host/` and `../USB_Device/` are **not** drop-in copies of the EVT
package: most of their files were changed for this firmware (see `NOTICE`).

Only these paths are used by the build (`Makefile`, `build.ps1`):

    EVT_Support/Core
    EVT_Support/Debug
    EVT_Support/Peripheral/inc
    EVT_Support/Peripheral/src   (gpio, rcc, tim, usart, misc)
    EVT_Support/Startup/startup_ch32v30x_D8C.S
    EVT_Support/Ld/Link.ld
