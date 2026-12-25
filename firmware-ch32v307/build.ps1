# build.ps1 - Build script for CH32V307 USB HID Latency firmware
# Usage: .\build.ps1                       (compile)
#        .\build.ps1 clean                 (clean build artifacts)
#        .\build.ps1 -Toolchain "<path>"   (toolchain folder, see below)
#        .\build.ps1 -Poll8k              (every HS device at 8 kHz; output *-8k.hex)
#        .\build.ps1 -Stock                (compile check with a stock RISC-V GCC,
#                                           e.g. the xPack 8.3.0-2.3; not for flashing,
#                                           see src/wch_irq.h)
#
# Toolchain: the WCH GCC that ships with MounRiver Studio (riscv-none-embed-gcc 8;
# a stock RISC-V GCC does not know the "WCH-Interrupt-fast" attribute). Give its
# "RISC-V Embedded GCC" folder with -Toolchain or the WCH_TOOLCHAIN environment
# variable, or put its bin folder on the PATH.

param(
    [Parameter(Position = 0)][string]$Action = "build",
    [string]$Toolchain = $env:WCH_TOOLCHAIN,
    [switch]$Stock,
    [switch]$Poll8k
)

$ErrorActionPreference = "Stop"

# Toolchain
if ($Toolchain) {
    $BIN = Join-Path $Toolchain "bin"
    if (-not (Test-Path (Join-Path $BIN "riscv-none-embed-gcc.exe"))) {
        Write-Host "riscv-none-embed-gcc.exe not found in $BIN" -ForegroundColor Red
        exit 1
    }
    $prefix = Join-Path $BIN "riscv-none-embed-"
} elseif (Get-Command "riscv-none-embed-gcc" -ErrorAction SilentlyContinue) {
    $prefix = "riscv-none-embed-"
} elseif ($Action -ne "clean") {
    Write-Host "WCH toolchain not found. Pass -Toolchain or set WCH_TOOLCHAIN to the" -ForegroundColor Red
    Write-Host "MounRiver 'RISC-V Embedded GCC' folder, e.g.:" -ForegroundColor Red
    Write-Host '  $env:WCH_TOOLCHAIN = "C:\MounRiver_Studio2\resources\app\resources\win32\components\WCH\Toolchain\RISC-V Embedded GCC"'
    exit 1
}
$CC      = "${prefix}gcc"
$AS      = "${prefix}gcc"
$LD      = "${prefix}gcc"
$OBJCOPY = "${prefix}objcopy"
$SIZE    = "${prefix}size"

$TARGET = "ch32v307-usbhid-latency"

# Flags
$DEFS   = "-DCH32V30x_D8C -DCDC_PRINT"
# Objects and output carry the variant name, like in the Makefile: a later make
# never links objects built with other options.
$VARIANT = ""
if ($Poll8k) { $DEFS += " -DPOLL_LIKE_PC=0"; $VARIANT += "-8k" }
if ($Stock)  { $DEFS += " -DSTOCK_GCC"; $VARIANT += "-stock" }
$TARGET += $VARIANT
$MCU    = "-march=rv32imac -mabi=ilp32 -msmall-data-limit=8 -msave-restore"
$OPT    = "-O2 -g"

$INCLUDES = @(
    "-Isrc",
    "-IUSB_Host",
    "-IUSB_Device",
    "-IEVT_Support/Core",
    "-IEVT_Support/Debug",
    "-IEVT_Support/Peripheral/inc"
) -join " "

$CFLAGS = "$MCU $DEFS $INCLUDES $OPT -Wall -Wno-unused-variable -Wno-unused-function -Werror=attributes -fdata-sections -ffunction-sections"
$ASFLAGS = "$MCU $DEFS $INCLUDES -Wall -fdata-sections -ffunction-sections"

$LDSCRIPT = "EVT_Support\Ld\Link.ld"
$LDFLAGS = "$MCU -T$LDSCRIPT -nostartfiles -Wl,--gc-sections -Wl,-Map=$TARGET.map,--cref -specs=nosys.specs -specs=nano.specs -lc -lm -lnosys"

# Handle clean
if ($Action -eq "clean") {
    Write-Host "Cleaning..." -ForegroundColor Yellow
    Get-ChildItem -Recurse -Filter "*.o" | Remove-Item -Force -ErrorAction SilentlyContinue
    Get-ChildItem "ch32v307-usbhid-latency*" -Include *.elf, *.hex, *.bin, *.map | Remove-Item -Force -ErrorAction SilentlyContinue
    Write-Host "Done." -ForegroundColor Green
    exit 0
}

# Source files
$C_SOURCES = @(
    "EVT_Support\Core\core_riscv.c",
    "EVT_Support\Debug\debug.c",
    "src\system_ch32v30x.c",
    "EVT_Support\Peripheral\src\ch32v30x_gpio.c",
    "EVT_Support\Peripheral\src\ch32v30x_rcc.c",
    "EVT_Support\Peripheral\src\ch32v30x_tim.c",
    "EVT_Support\Peripheral\src\ch32v30x_usart.c",
    "EVT_Support\Peripheral\src\ch32v30x_misc.c",
    "USB_Host\ch32v30x_usbhs_host.c",
    "USB_Host\usb_host_hid.c",
    "src\hid_report_parser.c",
    "src\poll_sched.c",
    "src\click.c",
    "src\detail_pkt.c",
    "USB_Device\ch32v30x_usbfs_device.c",
    "USB_Device\usb_desc.c",
    "src\main.c",
    "src\ch32v30x_it.c"
)

$ASM_SOURCES = @(
    "EVT_Support\Startup\startup_ch32v30x_D8C.S"
)

# Compile C sources
Write-Host "=== Compiling C sources ===" -ForegroundColor Cyan
$objects = @()
foreach ($src in $C_SOURCES) {
    $obj = $src -replace '\.c$', "$VARIANT.o"
    $objects += $obj
    Write-Host "  CC  $src"
    & $CC -c $CFLAGS.Split(" ") $src -o $obj
    if ($LASTEXITCODE -ne 0) {
        Write-Host "FAILED: $src" -ForegroundColor Red
        exit 1
    }
}

# Compile ASM sources
Write-Host "=== Compiling ASM sources ===" -ForegroundColor Cyan
foreach ($src in $ASM_SOURCES) {
    $obj = $src -replace '\.S$', "$VARIANT.o"
    $objects += $obj
    Write-Host "  AS  $src"
    & $AS -c $ASFLAGS.Split(" ") $src -o $obj
    if ($LASTEXITCODE -ne 0) {
        Write-Host "FAILED: $src" -ForegroundColor Red
        exit 1
    }
}

# Link
Write-Host "=== Linking ===" -ForegroundColor Cyan
& $LD $objects $LDFLAGS.Split(" ") -o "$TARGET.elf"
if ($LASTEXITCODE -ne 0) {
    Write-Host "LINK FAILED" -ForegroundColor Red
    exit 1
}

# Generate hex and bin
Write-Host "=== Generating HEX/BIN ===" -ForegroundColor Cyan
& $OBJCOPY -O ihex "$TARGET.elf" "$TARGET.hex"
& $OBJCOPY -O binary -S "$TARGET.elf" "$TARGET.bin"

# Print size
Write-Host "=== Size ===" -ForegroundColor Cyan
& $SIZE "$TARGET.elf"

Write-Host "`nBuild SUCCESS: $TARGET.elf / .hex / .bin" -ForegroundColor Green
