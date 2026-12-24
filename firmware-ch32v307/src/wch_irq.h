/* Interrupt handler attribute.
 *
 * The WCH GCC (MounRiver, riscv-none-embed-gcc 8.2) knows
 * interrupt("WCH-Interrupt-fast"): the handler relies on the CH32V307's
 * hardware register stacking (HPE). This is the official build.
 *
 * A stock RISC-V GCC (e.g. the xPack 8.3.0-2.3 used by CI) does not know it.
 * Built with -DSTOCK_GCC (make STOCK=1) the handlers use the standard
 * interrupt("machine") instead, which saves the registers in software: it
 * runs, but that build only exists to catch compile errors in CI and is not
 * the one to flash.
 *
 * The Makefile and build.ps1 pass -Werror=attributes, so a stock GCC without
 * -DSTOCK_GCC stops with an error instead of silently ignoring the WCH
 * attribute and producing handlers without an interrupt epilogue. */
#ifndef WCH_IRQ_H
#define WCH_IRQ_H

#ifdef STOCK_GCC
#define WCH_IRQ __attribute__((interrupt("machine")))
#else
#define WCH_IRQ __attribute__((interrupt("WCH-Interrupt-fast")))
#endif

#endif
