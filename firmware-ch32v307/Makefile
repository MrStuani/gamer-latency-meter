# Toolchain: the WCH GCC that ships with MounRiver Studio (riscv-none-embed-gcc 8;
# a stock RISC-V GCC does not know the "WCH-Interrupt-fast" attribute, see
# src/wch_irq.h). For a compile check with a stock GCC (CI uses the xPack
# riscv-none-embed-gcc 8.3.0-2.3):  make STOCK=1  — not a build to flash.
# Point WCH_TOOLCHAIN at its "RISC-V Embedded GCC" folder, either as an
# environment variable or on the command line:
#   make WCH_TOOLCHAIN="C:/MounRiver/.../Toolchain/RISC-V Embedded GCC"
# or leave it unset with riscv-none-embed-gcc on the PATH.
ifdef WCH_TOOLCHAIN
  BIN = $(WCH_TOOLCHAIN)/bin/
endif
PREFIX  = riscv-none-embed-
CC      = "$(BIN)$(PREFIX)gcc"
AS      = "$(BIN)$(PREFIX)gcc" -x assembler-with-cpp
LD      = "$(BIN)$(PREFIX)gcc"
OBJCOPY = "$(BIN)$(PREFIX)objcopy"
SIZE    = "$(BIN)$(PREFIX)size"

# Each variant has its own objects and output (ch32v307-usbhid-latency-8k.hex,
# -stock.elf...): switching options never reuses objects built with others.
VARIANT = $(if $(filter 8k,$(POLL)),-8k)$(if $(filter 1,$(STOCK)),-stock)
TARGET  = ch32v307-usbhid-latency$(VARIANT)
DEFS    = -DCH32V30x_D8C -DCDC_PRINT
# make POLL=8k  polls every device at 8 kHz instead of following bInterval
ifeq ($(POLL),8k)
  DEFS += -DPOLL_LIKE_PC=0
endif
ifeq ($(STOCK),1)
  DEFS += -DSTOCK_GCC
endif
MCU     = -march=rv32imac -mabi=ilp32 -msmall-data-limit=8 -msave-restore
OPT     = -O2 -g

INCLUDES = \
	-Isrc \
	-IUSB_Host \
	-IUSB_Device \
	-IEVT_Support/Core \
	-IEVT_Support/Debug \
	-IEVT_Support/Peripheral/inc

CFLAGS  = $(MCU) $(DEFS) $(INCLUDES) $(OPT) \
	-Wall -Wno-unused-variable -Wno-unused-function -Werror=attributes \
	-fdata-sections -ffunction-sections

ASFLAGS = $(MCU) $(DEFS) $(INCLUDES) -Wall -fdata-sections -ffunction-sections

LDSCRIPT = EVT_Support/Ld/Link.ld
LDFLAGS  = $(MCU) -T$(LDSCRIPT) \
	-nostartfiles \
	-Wl,--gc-sections \
	-Wl,-Map=$(TARGET).map,--cref \
	-specs=nosys.specs -specs=nano.specs \
	-lc -lm -lnosys

SRC_ASM = EVT_Support/Startup/startup_ch32v30x_D8C.S

SRC_CORE = \
	EVT_Support/Core/core_riscv.c \
	EVT_Support/Debug/debug.c \
	src/system_ch32v30x.c

SRC_PERIPH = \
	EVT_Support/Peripheral/src/ch32v30x_gpio.c \
	EVT_Support/Peripheral/src/ch32v30x_rcc.c \
	EVT_Support/Peripheral/src/ch32v30x_tim.c \
	EVT_Support/Peripheral/src/ch32v30x_usart.c \
	EVT_Support/Peripheral/src/ch32v30x_misc.c

SRC_USB = \
	USB_Host/ch32v30x_usbhs_host.c \
	USB_Host/usb_host_hid.c \
	src/hid_report_parser.c \
	src/poll_sched.c \
	src/click.c \
	src/detail_pkt.c \
	USB_Device/ch32v30x_usbfs_device.c \
	USB_Device/usb_desc.c

SRC_APP = \
	src/main.c \
	src/ch32v30x_it.c

SRC = $(SRC_CORE) $(SRC_PERIPH) $(SRC_USB) $(SRC_APP)
SRC_ASM_LIST = $(SRC_ASM)

OBJ  = $(SRC:.c=$(VARIANT).o)
OBJ += $(SRC_ASM_LIST:.S=$(VARIANT).o)

.PHONY: all clean size

all: $(TARGET).elf $(TARGET).hex $(TARGET).bin size

%$(VARIANT).o: %.c
	$(CC) -c $(CFLAGS) $< -o $@

%$(VARIANT).o: %.S
	$(AS) -c $(ASFLAGS) $< -o $@

$(TARGET).elf: $(OBJ)
	$(LD) $(OBJ) $(LDFLAGS) -o $@

$(TARGET).hex: $(TARGET).elf
	$(OBJCOPY) -O ihex $< $@

$(TARGET).bin: $(TARGET).elf
	$(OBJCOPY) -O binary -S $< $@

size: $(TARGET).elf
	$(SIZE) $<

# clean removes every variant
VARIANTS    = .o -8k.o -stock.o -8k-stock.o
CLEAN_FILES = $(foreach v,$(VARIANTS),$(SRC:.c=$(v)) $(SRC_ASM_LIST:.S=$(v)) \
	$(foreach e,elf hex bin map,ch32v307-usbhid-latency$(v:.o=.$(e))))
clean:
ifeq ($(OS),Windows_NT)
	-del /Q /F $(subst /,\,$(CLEAN_FILES)) 2>nul
else
	rm -f $(CLEAN_FILES)
endif
