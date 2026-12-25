/*
 * CH32V307 — USB HID 8kHz → GPIO: Bare-Metal Latency Measurement
 *
 * Single HID device (mouse or keyboard) on USBHS port. The poll is locked to the
 * USB SOF and runs at the rate the device asks for (bInterval), like a PC.
 * GPIO outputs:
 *   PA0 — click level (HIGH = pressed)
 *   PA1 — motion pulse (TIM2 CH2 one-shot, rises ~1us after the ISR, 10us wide, 100% hardware)
 *   PA2 — ISR debug toggle (measure ISR duration on oscilloscope)
 *   PA4 — status LED (off = not enumerated, blink = real USB IN errors,
 *         solid = polling healthy; a NAK from an idle mouse is not an error)
 *   PA5 — click LED, bit-exact copy of PA0 in the same atomic write
 *   PB10 — USART3 TX, 3 Mbps: one 16-byte detail packet per mouse report
 *          (dx, dy, buttons; detail_pkt.h) to the meter's GP5. Content only:
 *          the edges on PA0/PA1 stay the timing reference.
 */

#include "usb_host_config.h"
#include "wch_irq.h"
#include "hid_report_parser.h"
#include "poll_sched.h"
#include "click.h"
#include "detail_pkt.h"
#include "ch32v30x_usbfs_device.h"

/******************************************************************************/
/* Pin definitions */
#define PIN_CLICK       GPIO_Pin_0
#define PIN_MOTION      GPIO_Pin_1
#define PIN_DEBUG       GPIO_Pin_2
/* Status LED: decided by the 10 ms main loop, the 8 kHz ISR only publishes
   g_usb_err. */
#define PIN_LED_STATUS  GPIO_Pin_4
/* Click LED: rides in the SAME atomic write as PA0, so it is bit-exact with
   it — no extra delay, no extra bus cycle on the 8 kHz path. Wire the anode
   to the pin and the cathode through a resistor to GND (active high, same as
   the click level). */
#define PIN_LED_CLICK   GPIO_Pin_5
#define CLICK_OUT_HIGH()  GPIOA->BSHR = PIN_CLICK | PIN_LED_CLICK
#define CLICK_OUT_LOW()   GPIOA->BCR  = PIN_CLICK | PIN_LED_CLICK

#define FW_VERSION "ch32v307-usbhid-latency v1.2.1"

/* 1 = send the report detail packet on USART3/PB10 (default). */
#ifndef DETAIL_UART
#define DETAIL_UART 1
#endif
#define DETAIL_BAUD 3000000u

/* 1 = poll at the endpoint's bInterval, like a PC (default).
   0 = poll every device at 8 kHz, as this firmware did before. */
#ifndef POLL_LIKE_PC
#define POLL_LIKE_PC 1
#endif
#define POLL_MODE_NAME (POLL_LIKE_PC ? "bInterval (like a PC)" : "8k (HS 8 kHz, FS/LS 1 kHz)")

/* Boot-keyboard report is 8 bytes (modifier, reserved, 6 keycodes); it sizes
   s_hid_buf and bounds the key scan loop. */
#define BOOT_KEYB_LEN   8

/******************************************************************************/
/* Global variables */
ROOT_HUB_DEVICE  Dev = {0};
HOST_CTL         Ctl = {0};
uint8_t          DevDesc_Buf[ 18 ];
uint8_t          Com_Buf[ DEF_COM_BUF_LEN ];

volatile uint8_t g_button_state = 0;
volatile uint8_t g_click_armed = 0;      /* keyboard path only */

/* Mouse click rule (click.c). The ISR owns g_click; the main loop only asks
   for a reset (enumeration, or "BTN" from the PC), which the ISR applies at
   its next mouse report, so the state never changes under its feet. */
static click_t           g_click;
static volatile uint32_t g_btn_mask        = CLICK_ANY;
static volatile uint8_t  g_click_reset_req = 1;

/* Generic HID reports can be bigger than the 8-byte boot format (Report ID +
   buttons + wheel + X/Y/z + vendors), so the polling buffer is 64 bytes. The
   keyboard scan loop stays bounded by BOOT_KEYB_LEN. */
#define HID_REPORT_BUF_LEN  64

/* CDC telemetry (debug/diag build). Mirrors in text what the firmware decides
   to do, so it can be validated over the serial link instead of on a scope. */
#define HID_CDC_DIAG 0

#if HID_CDC_DIAG
volatile uint16_t g_diag_len;     /* last decoded report length         */
volatile uint8_t  g_diag_id;      /* report byte 0 (Report ID / buttons) */
volatile uint8_t  g_diag_buttons; /* last decoded button mask           */
volatile int32_t  g_diag_dx;      /* last decoded X movement            */
volatile int32_t  g_diag_dy;      /* last decoded Y movement            */
volatile uint32_t g_diag_motion;  /* motion pulses since last print     */
volatile uint8_t  g_diag_armed;   /* click arming state                 */
volatile uint8_t  g_diag_dirty;   /* state changed since last print     */
volatile uint32_t g_diag_ok;      /* successful IN transactions         */
volatile uint32_t g_diag_nak;     /* NAK (idle) responses (0x2A)        */
volatile uint32_t g_diag_err;     /* other failed transactions          */
volatile uint8_t  g_diag_last_err;/* last non-success USB code          */
volatile uint32_t g_diag_age;     /* polls w/o success (8 == ~1 ms)     */
volatile uint16_t g_diag_burst;   /* frames left in plug-in burst       */
uint8_t           g_diag_raw[ HID_REPORT_BUF_LEN ]; /* last raw report   */
#endif

/* Live report-format detection. Many mice ACK SET_PROTOCOL(Boot) but keep
   sending Report-ID frames (byte0 = report id). When the descriptor parser
   failed (LayoutAuto == 0) and the first frames show a constant nonzero
   byte0 in 1..15 with no frame ever having byte0 == 0, the device is
   report-format: switch to the empirical 1-byte layout and filter by the
   detected id. Decided once per enumeration. */
volatile uint8_t g_det_report_id = 0; /* 0 = undetected                */
volatile uint8_t g_det_done    = 0;   /* decision made (switch or boot)*/
volatile uint8_t g_det_saw_zero = 0;  /* saw byte0 == 0 (real buttons) */
volatile uint8_t g_det_probe   = 0;   /* candidate report id           */
volatile uint8_t g_det_n       = 0;   /* consecutive equal cands       */

/* Motion suppression after enumeration (~50 ms): some mice emit a one-shot
   "pilot" motion burst right after plugging in. Just like clicks (which are
   already gated by g_click_armed), the motion output stays LOW until this
   window elapses so plugging a mouse provokes nothing on the scope. */
volatile uint16_t g_motion_suppress_ticks = 0; /* 400 ticks == 50 ms */

/* A real USB IN transfer failed (a NAK does not count: that is a mouse sitting
   still, and the firmware already treats >100 ms without data as "idle").
   Written only inside the failure branch of the ISR, so the 8 kHz success path
   gains no instruction at all. The 10 ms loop consumes and clears it. */
volatile uint8_t g_usb_err = 0;

/* Work the ISR hands to the main loop (C3): clearing a STALL is a full control
   transfer (100 us waits, up to 10000 NAK retries), and printf shares the CDC
   ring with the main loop. The ISR only raises the flag; while a STALL waits
   for repair the ISR stops polling, so the two never share the host. */
static volatile uint8_t g_stall_pending = 0;
static volatile uint8_t g_det_print     = 0;   /* report id to announce, 0 = none */

/* Which ticks poll, and the TIM3 tick count (8 kHz) used as a clock. */
static poll_sched_t      g_sched  = { 1, 0 };
static volatile uint32_t g_ticks  = 0;

#if DETAIL_UART
/* Report detail (detail_pkt.h). The ISR owns all of these. The DMA reads
   s_det_buf; the ISR only rewrites it once the DMA has sent all 16 bytes. */
static uint8_t           s_det_buf[DETAIL_PKT_LEN];
static uint8_t           g_det_seq, g_det_clk, g_det_mot;
static volatile uint32_t g_det_drop;          /* DMA still busy: packet skipped */
#endif
static uint8_t           g_locked = 0;   /* poll phase locked to the SOF */

__attribute__((aligned(4))) static uint8_t s_hid_buf[HID_REPORT_BUF_LEN];

/* Setup requests: SetupGetDevDesc, SetupGetCfgDesc, SetupSetAddr, SetupSetConfig
   are already defined in ch32v30x_usbhs_host.h (guarded by DEF_USB_GEN_ENUM_CMD) */

/******************************************************************************/
/* GPIO Init — PA0/PA2/PA4/PA5 output, PA1 alternate function (TIM2 CH2) */
static void GPIO_Init_All(void)
{
    GPIO_InitTypeDef GPIO_InitStructure = {0};
    RCC_APB2PeriphClockCmd(RCC_APB2Periph_GPIOA, ENABLE);

    GPIO_InitStructure.GPIO_Pin = PIN_CLICK | PIN_DEBUG | PIN_LED_STATUS | PIN_LED_CLICK;
    GPIO_InitStructure.GPIO_Mode = GPIO_Mode_Out_PP;
    GPIO_InitStructure.GPIO_Speed = GPIO_Speed_50MHz;
    GPIO_Init(GPIOA, &GPIO_InitStructure);
    GPIO_ResetBits(GPIOA, PIN_CLICK);
    GPIO_ResetBits(GPIOA, PIN_DEBUG);
    /* Both LEDs start dark: nothing is enumerated yet. */
    GPIO_ResetBits(GPIOA, PIN_LED_STATUS | PIN_LED_CLICK);

    GPIO_InitStructure.GPIO_Pin = PIN_MOTION;
    GPIO_InitStructure.GPIO_Mode = GPIO_Mode_AF_PP;
    GPIO_InitStructure.GPIO_Speed = GPIO_Speed_50MHz;
    GPIO_Init(GPIOA, &GPIO_InitStructure);
    GPIO_ResetBits(GPIOA, PIN_MOTION);
}

/******************************************************************************/
/* USART3 TX on PB10, 3 Mbps (PCLK1 72 MHz / 16 / 1.5), fed by DMA1 channel 2.
   TX only: the meter never answers. 16 bytes take 53 us, under the 125 us
   poll period. */
#if DETAIL_UART
static void Detail_Uart_Init(void)
{
    GPIO_InitTypeDef  g = {0};
    USART_InitTypeDef u = {0};

    RCC_APB2PeriphClockCmd(RCC_APB2Periph_GPIOB, ENABLE);
    RCC_APB1PeriphClockCmd(RCC_APB1Periph_USART3, ENABLE);
    RCC_AHBPeriphClockCmd(RCC_AHBPeriph_DMA1, ENABLE);

    g.GPIO_Pin   = GPIO_Pin_10;
    g.GPIO_Mode  = GPIO_Mode_AF_PP;
    g.GPIO_Speed = GPIO_Speed_50MHz;
    GPIO_Init(GPIOB, &g);

    u.USART_BaudRate            = DETAIL_BAUD;
    u.USART_WordLength          = USART_WordLength_8b;
    u.USART_StopBits            = USART_StopBits_1;
    u.USART_Parity              = USART_Parity_No;
    u.USART_HardwareFlowControl = USART_HardwareFlowControl_None;
    u.USART_Mode                = USART_Mode_Tx;
    USART_Init(USART3, &u);
    USART_DMACmd(USART3, USART_DMAReq_Tx, ENABLE);
    USART_Cmd(USART3, ENABLE);

    /* memory -> peripheral, 8 bit, memory increment, normal mode, high priority */
    DMA1_Channel2->CFGR  = 0;
    DMA1_Channel2->PADDR = (uint32_t)&USART3->DATAR;
    DMA1_Channel2->MADDR = (uint32_t)s_det_buf;
    DMA1_Channel2->CNTR  = 0;
    DMA1_Channel2->CFGR  = DMA_CFGR1_DIR | DMA_CFGR1_MINC | DMA_CFGR1_PL_1;
}

/* From the poll ISR: pack and start the DMA, never wait. A packet that finds
   the DMA busy is skipped; its seq is used anyway so the meter sees the gap. */
static inline void Detail_Send(int32_t dx, int32_t dy, uint32_t buttons, uint8_t flags)
{
    if (flags & DETAIL_F_CLICK)  g_det_clk++;
    if (flags & DETAIL_F_MOTION) g_det_mot++;
    uint8_t seq = g_det_seq++;
    if (DMA1_Channel2->CNTR != 0) { g_det_drop++; return; }
    DMA1_Channel2->CFGR &= ~DMA_CFGR1_EN;
    detail_pack(s_det_buf, seq, g_ticks * 125u, dx, dy, buttons, flags, g_det_clk, g_det_mot);
    DMA1_Channel2->CNTR = DETAIL_PKT_LEN;
    DMA1_Channel2->CFGR |= DMA_CFGR1_EN;
}
#endif

/******************************************************************************/
/* TIM2 PWM One-Shot — Motion pulse 100% hardware
 *
 * PWM1 with OCPolarity_Low: the output is LOW while CNT < CCR and HIGH from
 * CCR to ARR. The one-shot stops with CNT = 0, so it idles LOW. The rising
 * edge therefore comes MOTION_DELAY_TICKS timer ticks (1 µs prescaler) after
 * the ISR starts the timer. 1 is the minimum: with CCR = 0 the output would
 * idle HIGH. This delay is a systematic offset of the measurement, documented
 * in the README; it was 10 ticks before (CCR = 10). */
#define MOTION_DELAY_TICKS 1
#define MOTION_PULSE_US    10

static void TIM2_Motion_Init(uint16_t pulse_us)
{
    TIM_TimeBaseInitTypeDef TIM_TimeBaseStructure = {0};
    TIM_OCInitTypeDef TIM_OCInitStructure = {0};

    RCC_APB1PeriphClockCmd(RCC_APB1Periph_TIM2, ENABLE);

    /* HIGH for CNT = CCR..ARR, i.e. pulse_us ticks; the update event then
       stops the timer with CNT = 0 < CCR, back in the LOW (idle) state. */
    TIM_TimeBaseStructure.TIM_Period = MOTION_DELAY_TICKS + pulse_us - 1;
    TIM_TimeBaseStructure.TIM_Prescaler = (SystemCoreClock / 1000000) - 1;
    TIM_TimeBaseStructure.TIM_ClockDivision = TIM_CKD_DIV1;
    TIM_TimeBaseStructure.TIM_CounterMode = TIM_CounterMode_Up;
    TIM_TimeBaseInit(TIM2, &TIM_TimeBaseStructure);

    TIM_OCInitStructure.TIM_OCMode = TIM_OCMode_PWM1;
    TIM_OCInitStructure.TIM_OutputState = TIM_OutputState_Enable;
    TIM_OCInitStructure.TIM_Pulse = MOTION_DELAY_TICKS;
    TIM_OCInitStructure.TIM_OCPolarity = TIM_OCPolarity_Low;
    TIM_OC2Init(TIM2, &TIM_OCInitStructure);

    TIM_SelectOnePulseMode(TIM2, TIM_OPMode_Single);
}

/******************************************************************************/
/* TIM3 8kHz — Heartbeat ISR trigger */
static void TIM3_Init_8KHz(void)
{
    TIM_TimeBaseInitTypeDef TIM_TimeBaseStructure = {0};
    NVIC_InitTypeDef NVIC_InitStructure = {0};

    RCC_APB1PeriphClockCmd(RCC_APB1Periph_TIM3, ENABLE);

    TIM_TimeBaseStructure.TIM_Period = 125 - 1;
    TIM_TimeBaseStructure.TIM_Prescaler = (SystemCoreClock / 1000000) - 1;
    TIM_TimeBaseStructure.TIM_ClockDivision = TIM_CKD_DIV1;
    TIM_TimeBaseStructure.TIM_CounterMode = TIM_CounterMode_Up;
    TIM_TimeBaseInit(TIM3, &TIM_TimeBaseStructure);

    TIM_ClearITPendingBit(TIM3, TIM_IT_Update);
    TIM_ITConfig(TIM3, TIM_IT_Update, ENABLE);

    NVIC_InitStructure.NVIC_IRQChannel = TIM3_IRQn;
    NVIC_InitStructure.NVIC_IRQChannelPreemptionPriority = 1;
    NVIC_InitStructure.NVIC_IRQChannelSubPriority = 0;
    NVIC_InitStructure.NVIC_IRQChannelCmd = ENABLE;
    NVIC_Init(&NVIC_InitStructure);

    TIM_Cmd(TIM3, ENABLE);
    NVIC_EnableIRQ(TIM3_IRQn);
}

/******************************************************************************/
/* TIM3 ISR — The critical path (~16us of 125us available) */
void TIM3_IRQHandler(void) WCH_IRQ;
void TIM3_IRQHandler(void)
{
    if (TIM_GetITStatus(TIM3, TIM_IT_Update) == RESET) return;
    TIM_ClearITPendingBit(TIM3, TIM_IT_Update);
    g_ticks++;

    if (g_motion_suppress_ticks && Ctl.InterfaceNum)
        g_motion_suppress_ticks--;   /* time window since enumeration */

    /* Not this device's turn: a PC would not ask now either. */
    if (!poll_sched_due(&g_sched)) return;

    GPIOA->BSHR = PIN_DEBUG;

    /* No HID interface enumerated yet (e.g. device disconnected), or a STALL
       waiting for the main loop to clear it */
    if (Ctl.InterfaceNum == 0 || g_stall_pending)
    {
        GPIOA->BCR = PIN_DEBUG;
        return;
    }

    uint16_t len;
    uint8_t s = USBHSH_GetEndpData(
        Ctl.Interface[0].InEndpAddr[0],
        &Ctl.Interface[0].InEndpTog[0],
        s_hid_buf, sizeof(s_hid_buf), &len);

    if (s == ERR_SUCCESS)
    {
#if HID_CDC_DIAG
        g_diag_age = 0;
        g_diag_ok++;
#endif

        /* Only decode frames belonging to the expected Report ID (when the
           device uses one). Auxiliary reports (wheel/vendor) keep the last
           click/motion state instead of corrupting the offsets. */
        uint8_t frame_ok = (Ctl.Interface[0].ReportID == 0)
                           || (len >= 1 && s_hid_buf[0] == Ctl.Interface[0].ReportID);

        /* Live detection when there is no parsed layout (boot fallback) */
        if (frame_ok && len >= 1 && !Ctl.Interface[0].LayoutAuto && !g_det_done)
        {
            uint8_t b0 = s_hid_buf[0];

            if (b0 == 0)
            {
                g_det_saw_zero = 1;    /* boot mouse idle/motion frame */
                g_det_probe = 0;
                g_det_n = 0;
            }
            else if (b0 <= 15)
            {
                if (g_det_probe == 0)        { g_det_probe = b0; g_det_n = 1; }
                else if (b0 == g_det_probe)  { g_det_n++; }
                else                         { g_det_saw_zero = 1; g_det_probe = 0; g_det_n = 0; }

                if (g_det_n >= 4)
                {
                    g_det_done = 1;
                    if (!g_det_saw_zero)
                    {
                        g_det_report_id = g_det_probe;

                        if (Ctl.Interface[0].Type == DEC_MOUSE)
                        {
                            Ctl.Interface[0].BtnOffset = 1;
                            Ctl.Interface[0].BtnBits   = 8;
                            Ctl.Interface[0].XOffset   = 2;
                            Ctl.Interface[0].YOffset   = 3;
                        }
                        else
                        {
                            Ctl.Interface[0].ModOffset = 1;
                            Ctl.Interface[0].KeyOffset = 2;
                        }
                        Ctl.Interface[0].ReportID = g_det_report_id;
                        g_det_print = g_det_report_id;   /* printed by the main loop */
#if HID_CDC_DIAG
                        g_diag_dirty = 1;
#endif
                    }
                    g_det_probe = 0;
                    g_det_n = 0;
                }
            }
            else
            {
                g_det_saw_zero = 1;
                g_det_probe = 0;
                g_det_n = 0;
            }
        }

        if (frame_ok && Ctl.Interface[0].Type == DEC_MOUSE)
        {
            uint32_t buttons;   /* one bit per button */
            int32_t dx, dy;

            if (Ctl.Interface[0].LayoutAuto)
            {
                /* Automatic layout (HID Report Descriptor): offsets are in
                   BITS. Guard by comparing against the bytes actually
                   received (len * 8). Buttons read as one count-bit mask. */
                buttons = (Ctl.Interface[0].BtnValid &&
                           ((uint32_t)Ctl.Interface[0].BtnBitOff + Ctl.Interface[0].BtnBitCount)
                               <= ((uint32_t)len * 8u))
                          ? (uint32_t)hid_bits(s_hid_buf, Ctl.Interface[0].BtnBitOff,
                                               Ctl.Interface[0].BtnBitCount, 0)
                          : 0;
                dx = ((uint32_t)Ctl.Interface[0].XBitOff + Ctl.Interface[0].XBitSize)
                           <= ((uint32_t)len * 8u)
                     ? hid_bits(s_hid_buf, Ctl.Interface[0].XBitOff,
                                Ctl.Interface[0].XBitSize, Ctl.Interface[0].XSigned)
                     : 0;
                dy = ((uint32_t)Ctl.Interface[0].YBitOff + Ctl.Interface[0].YBitSize)
                           <= ((uint32_t)len * 8u)
                     ? hid_bits(s_hid_buf, Ctl.Interface[0].YBitOff,
                                Ctl.Interface[0].YBitSize, Ctl.Interface[0].YSigned)
                     : 0;
            }
            else
            {
                uint8_t btnMask = (Ctl.Interface[0].BtnBits >= 8)
                                  ? 0xFF : (uint8_t)((1u << Ctl.Interface[0].BtnBits) - 1);
                buttons = (Ctl.Interface[0].BtnOffset < len)
                          ? (s_hid_buf[Ctl.Interface[0].BtnOffset] & btnMask) : 0;
                dx = (Ctl.Interface[0].XOffset == 0xFF || Ctl.Interface[0].XOffset >= len)
                     ? 0 : (int8_t)s_hid_buf[Ctl.Interface[0].XOffset];
                dy = (Ctl.Interface[0].YOffset == 0xFF || Ctl.Interface[0].YOffset >= len)
                     ? 0 : (int8_t)s_hid_buf[Ctl.Interface[0].YOffset];
            }

#if HID_CDC_DIAG
            static uint16_t l_len = 0xFFFF;
            static uint8_t  l_id = 0xFF, l_btn = 0xFF;
            static int32_t  l_dx = 0x7FFFFFFF, l_dy = 0x7FFFFFFF;

            if (g_diag_burst)
            {
                g_diag_burst--;
                g_diag_dirty = 1;   /* log every frame during plug-in burst */
            }

            g_diag_len     = len;
            g_diag_id      = (len >= 1) ? s_hid_buf[0] : 0;
            g_diag_buttons = (uint8_t)buttons;
            g_diag_dx      = dx;
            g_diag_dy      = dy;
            if (l_len != g_diag_len || l_id != g_diag_id ||
                l_btn != g_diag_buttons || l_dx != g_diag_dx || l_dy != g_diag_dy)
            {
                memcpy(g_diag_raw, s_hid_buf,
                       (len <= HID_REPORT_BUF_LEN) ? len : HID_REPORT_BUF_LEN);
                g_diag_dirty = 1;
                l_len = g_diag_len; l_id = g_diag_id; l_btn = g_diag_buttons;
                l_dx = g_diag_dx;   l_dy = g_diag_dy;
            }
#endif

            /* A button counts when it goes from released to pressed; a held or
               stuck one does not hide the others (click.h). */
            if (g_click_reset_req)
            {
                g_click_reset_req = 0;
                click_reset(&g_click, g_btn_mask);
            }
            uint8_t det_flags = Ctl.Interface[0].LayoutAuto ? 0 : DETAIL_F_GUESSED;
            {
                uint8_t lvl = click_update(&g_click, buttons);
                if (lvl != g_button_state)
                {
                    if (lvl) CLICK_OUT_HIGH(); else CLICK_OUT_LOW();
                    g_button_state = lvl;
                    if (lvl) det_flags |= DETAIL_F_CLICK;
                }
            }

#if HID_CDC_DIAG
            if (g_diag_armed != g_click_armed)
            {
                g_diag_armed = g_click_armed;
                g_diag_dirty = 1;
            }
#endif

            if (dx != 0 || dy != 0)
            {
                if (g_motion_suppress_ticks == 0)
                {
#if HID_CDC_DIAG
                    g_diag_motion++;
                    g_diag_dirty = 1;
#endif
                    /* CH2CCxR preload = MOTION_DELAY_TICKS (1 µs prescaler): the
                       motion pulse rises ~1 µs after this write — systematic
                       measurement offset, documented in the README. */
                    TIM2->CH2CVR = MOTION_DELAY_TICKS;
                    TIM2->CNT = 0;
                    TIM2->SWEVGR |= TIM_UG;
                    TIM2->CTLR1 |= TIM_CEN;
                    det_flags |= DETAIL_F_MOTION;
                }
            }

#if DETAIL_UART
            /* After both edges: the packet costs about 1 us and never delays them. */
            Detail_Send(dx, dy, buttons, det_flags);
#endif
        }
        else if (frame_ok && Ctl.Interface[0].Type == DEC_KEY)
        {
            uint8_t modifiers = (Ctl.Interface[0].ModOffset < len)
                                ? s_hid_buf[Ctl.Interface[0].ModOffset] : 0;
            uint8_t any_key = (modifiers != 0);

            if (!any_key)
            {
                for (uint8_t k = Ctl.Interface[0].KeyOffset; k < BOOT_KEYB_LEN; k++)
                {
                    if (k < len && s_hid_buf[k] != 0) { any_key = 1; break; }
                }
            }

            if (any_key == 0) g_click_armed = 1;
            if (g_click_armed)
            {
                if (any_key)
                {
                    if (!g_button_state)
                        CLICK_OUT_HIGH();
                    g_button_state = 1;
                }
                else
                {
                    if (g_button_state)
                        CLICK_OUT_LOW();
                    g_button_state = 0;
                }
            }
            else if (g_button_state)
            {
                CLICK_OUT_LOW();
                g_button_state = 0;
            }
        }
    }
    else
    {
        /* NAK is the normal state of an idle mouse, not a fault. This test sits
           outside the #if on purpose: it is what separates "idle" from "broken"
           for the status LED, and HID_CDC_DIAG is 0 in the shipped build. */
        uint8_t idle_nak = (s == (USB_PID_NAK | ERR_USB_TRANSFER));
#if HID_CDC_DIAG
        g_diag_age++;
        if (idle_nak)
            g_diag_nak++;
        else
        {
            g_diag_err++;
            g_diag_last_err = s;
        }
#endif
        if (!idle_nak)
            g_usb_err = 1;


        if (s == (USB_PID_STALL | ERR_USB_TRANSFER))
            g_stall_pending = 1;     /* cleared by the main loop (Stall_Repair) */
    }

    GPIOA->BCR = PIN_DEBUG;
}

/******************************************************************************/
/* HID report layout.
 *
 * boot_protocol == 1: SET_PROTOCOL(Boot) succeeded, so the report is the fixed
 *   format from the HID 1.11 spec — mouse: [buttons, X, Y] (3 bytes, no Report
 *   ID); keyboard: [modifier, reserved, key0..5] (8 bytes).
 * boot_protocol == 0: DEV keeps its factory Report Protocol (SET_PROTOCOL not
 *   supported). The layout is the empirically observed one: a 0x01 Report ID
 *   byte in position 0, then buttons, X, Y. */
static void HID_SetReportLayout(uint8_t boot_protocol)
{
    Ctl.Interface[0].ModOffset = 0;
    Ctl.Interface[0].KeyOffset = 2;

    if (boot_protocol)
    {
        Ctl.Interface[0].ReportID  = 0;
        Ctl.Interface[0].BtnOffset = 0;
        Ctl.Interface[0].BtnBits   = 3;
        Ctl.Interface[0].XOffset   = 1;
        Ctl.Interface[0].YOffset   = 2;
        printf("[hid] layout (boot): btn@0, X@1, Y@2\r\n");
    }
    else
    {
        Ctl.Interface[0].ReportID  = 1;
        Ctl.Interface[0].BtnOffset = 1;
        Ctl.Interface[0].BtnBits   = 3;
        Ctl.Interface[0].XOffset   = 2;
        Ctl.Interface[0].YOffset   = 3;
        printf("[hid] layout (report): ReportID=1, btn@1, X@2, Y@3\r\n");
    }
}

/******************************************************************************/
/* Pick the HID interface to poll (mouse preferred over keyboard, see
   HID_FindBootInterface) and copy it into Ctl.Interface[0]. */
static uint8_t Find_HID_EP_In(uint8_t *buf, uint16_t len)
{
    hid_intf_t it;

    if (HID_FindBootInterface(buf, len, &it) != HID_PARSE_OK)
        return ERR_USB_UNSUPPORT;

    Ctl.Interface[0].Type              = (it.type == HID_INTF_KEYBOARD) ? DEC_KEY : DEC_MOUSE;
    Ctl.Interface[0].IntfNum           = it.intf_num;
    Ctl.Interface[0].ReportDescLen     = it.report_desc_len;
    Ctl.Interface[0].InEndpAddr[0]     = it.ep_addr;
    Ctl.Interface[0].InEndpSize[0]     = it.ep_size;
    Ctl.Interface[0].InEndpInterval[0] = it.ep_interval;
    Ctl.Interface[0].InEndpNum         = 1;
    /* Ctl.InterfaceNum is set by Enumerate_Device only at the very end, so the
       8 kHz ISR does not poll the IN endpoint while EP0 control transfers
       (SET_PROTOCOL/SET_IDLE/GET_DESCRIPTOR) are still in flight (they share
       the same host controller). */
    return ERR_SUCCESS;
}

/******************************************************************************/
/* Linear enumeration — runs once at startup, blocking */
static uint8_t Enumerate_Device(void)
{
    uint8_t s;
    uint8_t cnt = 0;
    uint16_t len;
    uint16_t i;
    uint8_t cfg_val;

    /* Start from a clean interface table: a previous failed attempt may have
       filled part of it. The ISR is idle here (Ctl.InterfaceNum == 0). */
    memset(&Ctl, 0, sizeof(Ctl));
    g_stall_pending = 0;   /* a STALL of the previous device is not this one's */
    g_det_print     = 0;

RETRY:
    Delay_Ms(100);
    cnt++;
    Delay_Ms(8 << cnt);

    USBHSH_ResetRootHubPort(0);
    {
        uint8_t rc = 0;
        for (i = 0; i < 100; i++)
        {
            if (USBHSH_EnableRootHubPort(&Dev.bSpeed) == ERR_SUCCESS)
            {
                i = 0;
                rc++;
                if (rc > 6) break;
            }
            Delay_Ms(1);
        }
        if (i && cnt <= 5) goto RETRY;
        if (i) return ERR_USB_DISCON;
    }

    s = USBHSH_GetDeviceDescr(&Dev.bEp0MaxPks, DevDesc_Buf);
    if (s != ERR_SUCCESS && cnt <= 5) goto RETRY;
    if (s != ERR_SUCCESS) return s;

    Dev.bAddress = 0x02;
    s = USBHSH_SetUsbAddress(Dev.bEp0MaxPks, Dev.bAddress);
    if (s != ERR_SUCCESS && cnt <= 5) goto RETRY;
    if (s != ERR_SUCCESS) return s;
    Delay_Ms(5);

    s = USBHSH_GetConfigDescr(Dev.bEp0MaxPks, Com_Buf, sizeof(Com_Buf), &len);
    if (s != ERR_SUCCESS && cnt <= 5) goto RETRY;
    if (s != ERR_SUCCESS) return s;

    cfg_val = ((PUSB_CFG_DESCR)Com_Buf)->bConfigurationValue;

    s = USBHSH_SetUsbConfig(Dev.bEp0MaxPks, cfg_val);
    if (s != ERR_SUCCESS && cnt <= 5) goto RETRY;
    if (s != ERR_SUCCESS) return s;

    s = Find_HID_EP_In(Com_Buf, len);
    if (s != ERR_SUCCESS) return s;

    /* Arm the pilot-jolt window as soon as the interface goes live: on a
       re-enumeration the ISR is already polling while this function keeps
       running, and the device's plug-in burst can arrive in this gap. */
    g_motion_suppress_ticks = 400;   /* 50 ms of silent motion */

    /* PC-like behaviour: do NOT force Boot protocol on mice whose report
       descriptor we are going to parse. Every device tested acked
       SET_PROTOCOL(Boot) but keeps sending Report-ID frames anyway (fake-boot),
       and at least one mouse degrades to button-only reports while in Boot
       mode — it works normally on a PC, which leaves mice in the native Report
       protocol. The keyboard keeps the legacy Boot protocol. SET_IDLE(0) is
       kept: the device reports immediately on change. */
    uint8_t boot = 0;
    if (Ctl.Interface[0].Type != DEC_MOUSE)
    {
        boot = (HID_SetProtocol(Dev.bEp0MaxPks, Ctl.Interface[0].IntfNum)
                == ERR_SUCCESS);
        if (!boot)
            printf("[hid] warn: SET_PROTOCOL(Boot) failed, using report layout\r\n");
    }
    HID_SetIdle(Dev.bEp0MaxPks, Ctl.Interface[0].IntfNum, 0, 0);

    HID_SetReportLayout(boot);

    /* Automatic layout from the HID Report Descriptor (mouse only). When the
       parser recovers the X/Y/buttons bit positions, the ISR reads them through
       the *Bit fields; otherwise the fixed boot layout set above is kept as
       fallback. The keyboard always uses the boot layout. */
    if (Ctl.Interface[0].Type == DEC_MOUSE)
    {
        static uint8_t rdesc_buf[HID_RDESC_MAX];
        uint16_t want = (Ctl.Interface[0].ReportDescLen
                         && Ctl.Interface[0].ReportDescLen <= HID_RDESC_MAX)
                        ? Ctl.Interface[0].ReportDescLen : HID_RDESC_MAX;
        hid_mouse_layout_t layout;
        uint8_t rdesc_ok = 0;

        /* The descriptor read on EP0 is transiently flaky (it failed even on
           cold boots); retry a few times before falling back to the
           empirical layout. */
        for (uint8_t attempt = 0; attempt < 4 && !rdesc_ok; attempt++)
        {
            if (HID_GetReportDescr(Dev.bEp0MaxPks, Ctl.Interface[0].IntfNum,
                                   rdesc_buf, want, &len) == ERR_SUCCESS
                && HID_ParseMouseLayout(rdesc_buf, len, &layout) == HID_PARSE_OK)
            {
                rdesc_ok = 1;
            }
            else
            {
                Delay_Ms(20);
            }
        }

        if (rdesc_ok)
        {
            Ctl.Interface[0].ReportID    = layout.report_id;
            Ctl.Interface[0].LayoutAuto  = 1;
            Ctl.Interface[0].BtnValid    = layout.btn.valid;
            Ctl.Interface[0].BtnBitOff   = layout.btn.bit_off;
            Ctl.Interface[0].BtnBitSize  = layout.btn.bit_size;
            Ctl.Interface[0].BtnBitCount = layout.btn.count;
            Ctl.Interface[0].XBitOff     = layout.x.bit_off;
            Ctl.Interface[0].XBitSize    = layout.x.bit_size;
            Ctl.Interface[0].XSigned     = layout.x.is_signed;
            Ctl.Interface[0].YBitOff     = layout.y.bit_off;
            Ctl.Interface[0].YBitSize    = layout.y.bit_size;
            Ctl.Interface[0].YSigned     = layout.y.is_signed;

            printf("[hid] auto: report_id=%u btn{off=%u,count=%u} "
                   "X{off=%u,size=%u,signed=%u} Y{off=%u,size=%u,signed=%u}\r\n",
                   layout.report_id,
                   layout.btn.bit_off, layout.btn.count,
                   layout.x.bit_off, layout.x.bit_size, layout.x.is_signed,
                   layout.y.bit_off, layout.y.bit_size, layout.y.is_signed);
        }
        else
        {
            /* No report descriptor recovered. The mouse stays in its native
               Report protocol (like on a PC) — never force Boot here: some
               devices really switch to a degraded/garbage boot mode that the
               live format detection cannot undo (byte0 == 0). The empirical
               report layout is kept and live detection refines the Report ID
               from the actual frames. */
            printf("\r\n[hid] !!! WARNING: GUESSED LAYOUT !!!\r\n"
                   "[hid] descriptor parse failed (rdesc_len=%u): buttons/X/Y are read\r\n"
                   "[hid] from fixed 8-bit offsets. On a 16-bit mouse motion is WRONG.\r\n"
                   "[hid] Do not trust motion results from this mouse.\r\n\r\n",
                   (unsigned)Ctl.Interface[0].ReportDescLen);
#if HID_CDC_DIAG
            printf("[rdesc] ");
            for (i = 0; i < len && i < HID_RDESC_MAX; i++)
                printf("%02X ", rdesc_buf[i]);
            printf("\r\n");
#endif
        }
    }

    /* Interface goes live only now: the whole enumeration (EP0 control
       transfers) has finished, so the 8 kHz ISR starts polling the IN
       endpoint from a clean state on both first boot and re-enumeration. */
    g_click_reset_req = 1;   /* buttons held now count only after a release */
    /* How long the poll ISR may wait for an IN, by bus speed (C2). Set before
       the interface goes live, so the first poll already uses it. */
    USBHSH_IsrWaitUs = (Dev.bSpeed == USB_HIGH_SPEED) ? DEF_ISR_WAIT_US_HS
                     : (Dev.bSpeed == USB_FULL_SPEED) ? DEF_ISR_WAIT_US_FS
                     : DEF_ISR_WAIT_US_LS;
    Ctl.InterfaceNum = 1;

    Dev.bStatus = ROOT_DEV_SUCCESS;
    return ERR_SUCCESS;
}

/******************************************************************************/
/* Status LED (PA4) — decided here, in the 10 ms loop, never in the ISR
 *
 *   dark            nothing enumerated (or unplugged)
 *   blinking 200 ms a real USB IN error happened; a single lost packet
 *                   blinks once and then goes back to solid on its own, and
 *                   sustained errors keep it blinking because every failing
 *                   poll re-arms it
 *   solid           enumerated and polling healthy — a mouse sitting still
 *                   NAKs forever, which is healthy, so this stays solid with
 *                   no mouse movement
 *
 * A frozen mouse is indistinguishable from an idle one over HID (both just
 * NAK). The click LED on PA5 is the data-path proof: click and it lights. */
#define LED_BLINK_TICKS  20   /* 200 ms at 10 ms per loop */
static void LED_Status_Update(void)
{
    static uint16_t blink = 0;
    static uint8_t  lit   = 1;

    if (g_usb_err)
    {
        g_usb_err = 0;
        blink = LED_BLINK_TICKS;
    }

    if (Dev.bStatus != ROOT_DEV_SUCCESS)
    {
        GPIO_ResetBits(GPIOA, PIN_LED_STATUS);
        blink = 0;
        lit   = 1;
        return;
    }

    if (blink)
    {
        lit = !lit;
        if (--blink == 0) lit = 1;   /* solid again, no further blinking */
    }

    if (lit) GPIO_SetBits(GPIOA, PIN_LED_STATUS);
    else     GPIO_ResetBits(GPIOA, PIN_LED_STATUS);
}

/******************************************************************************/
/* Enumeration retry
 *
 * USBHSH_CheckRootHubPortStatus reports ROOT_DEV_CONNECTED only on an attach
 * EVENT. When enumeration fails with the device still plugged in (flaky EP0,
 * slow device, or no device at power-up and one plugged later), no new event
 * comes, so the main loop also retries every ENUM_RETRY_TICKS while the port
 * still sees a device attached. */
#define ENUM_RETRY_TICKS  100   /* 1 s at 10 ms per loop */

static uint8_t Port_Attached(void)
{
    return (USBHSH->MIS_ST & USBHS_UMS_DEV_ATTACH) != 0;
}

/******************************************************************************/
/* Poll timing: SOF lock + bInterval
 *
 * TIM3 and the USB PHY run from the same crystal, so once TIM3 is aligned to a
 * SOF it stays aligned. Without this the distance between the two was drawn at
 * every boot, and moved the average latency of SOF-synchronous mice by up to
 * 125 us between sessions.
 *
 * The SOF flag in host mode is not covered by the WCH examples. So it is
 * checked, not trusted: three equal distances of 125 us or 1 ms, or the
 * firmware says so in the log and keeps the free-running poll. */
#define SOF_WAIT_US      1500u    /* a frame is 1000 us */
#define PHASE_CHECK_TICKS 8000u   /* 1 s */

static void TIM4_Clock_Init(void)     /* free-running 1 us clock */
{
    TIM_TimeBaseInitTypeDef t = {0};
    RCC_APB1PeriphClockCmd(RCC_APB1Periph_TIM4, ENABLE);
    t.TIM_Period = 0xFFFF;
    t.TIM_Prescaler = (SystemCoreClock / 1000000) - 1;
    t.TIM_ClockDivision = TIM_CKD_DIV1;
    t.TIM_CounterMode = TIM_CounterMode_Up;
    TIM_TimeBaseInit(TIM4, &t);
    TIM_Cmd(TIM4, ENABLE);
}

/* Wait for the next SOF. 1 = seen, 0 = timed out. */
static uint8_t Sof_Wait(void)
{
    uint16_t start = (uint16_t)TIM4->CNT;
    USBHSH->INT_FG = USBHS_UIF_HST_SOF;                 /* write 1 to clear */
    while ((USBHSH->INT_FG & USBHS_UIF_HST_SOF) == 0)
        if ((uint16_t)((uint16_t)TIM4->CNT - start) > SOF_WAIT_US) return 0;
    return 1;
}

/* Interrupts off for up to ~5 ms: call it only when nothing is being measured
   (after enumeration), never on the 8 kHz path. */
static void Poll_Sync(void)
{
    uint8_t  kind = SOF_KIND_NONE, ok;
    uint16_t t0, d[3] = {0};

    g_locked = 0;
    __disable_irq();
    ok = Sof_Wait();
    t0 = (uint16_t)TIM4->CNT;
    for (uint8_t i = 0; ok && i < 3; i++)
    {
        ok = Sof_Wait();
        uint16_t t = (uint16_t)TIM4->CNT;
        d[i] = (uint16_t)(t - t0);
        t0 = t;
        if (i == 0) kind = poll_sof_kind(d[0]);
        if (kind == SOF_KIND_NONE || poll_sof_kind(d[i]) != kind) ok = 0;
    }

    /* The measured SOF rate is the bus speed; the port register is the
       fallback when there is no SOF to measure. */
    uint8_t hs = ok ? (kind == SOF_KIND_MICROFRAME)
                    : (USBHSH_CheckRootHubPortSpeed() == USB_HIGH_SPEED);
    uint16_t period = poll_period_mode(POLL_LIKE_PC, hs, Ctl.Interface[0].InEndpInterval[0]);

    if (ok && Sof_Wait())
    {
        TIM3->SWEVGR = TIM_UG;                          /* also restarts the prescaler */
        TIM3->CNT = poll_cnt_at_sof();
        TIM_ClearITPendingBit(TIM3, TIM_IT_Update);
        g_locked = 1;
    }
    poll_sched_reset(&g_sched, period);
    __enable_irq();

    if (g_locked)
        printf("[poll] locked to SOF (%s, %uus), ", hs ? "HS" : "FS/LS", d[0]);
    else
        printf("[poll] warn: SOF not usable (%u %u %u), free-running phase, ",
               d[0], d[1], d[2]);
    printf("mode=%s bInterval=%u -> every %lu us\r\n",
           POLL_LIKE_PC ? "bInterval" : "8k",
           Ctl.Interface[0].InEndpInterval[0],
           (unsigned long)period * POLL_TICK_US);
}

/* Once a second: is TIM3 still where the lock left it? Runs in the main loop
   with interrupts on; the SOF falls outside the poll ISR, so reading it here
   costs the measurement nothing. Three bad reads in a row mark the lock as
   lost. It is NOT re-locked here: Poll_Sync turns interrupts off for up to
   ~6 ms, and a measurement may be running (a click in that window would come
   out ~6 ms late). Re-plugging the mouse re-enumerates and locks again. */
static void Poll_Check(void)
{
    static uint32_t last = 0;
    static uint8_t  bad  = 0;

    if (!g_locked || Ctl.InterfaceNum == 0) { bad = 0; last = g_ticks; return; }
    if ((uint32_t)(g_ticks - last) < PHASE_CHECK_TICKS) return;
    last = g_ticks;

    if (!Sof_Wait()) { bad++; }
    else
    {
        int16_t e = poll_phase_err((uint16_t)TIM3->CNT);
        if (e < -3 || e > 3) bad++; else bad = 0;
    }
    if (bad >= 3)
    {
        bad = 0;
        g_locked = 0;
        printf("[poll] warn: phase lost, free-running now; re-plug the mouse to lock again\r\n");
    }
}

/******************************************************************************/
/* Main loop pace: 10 ms counted on g_ticks (TIM3, 8 per ms), not on SysTick.
   Delay_Ms is left to the enumeration, when the ISR does not transfer. A late
   loop (enumeration, Poll_Sync) starts a fresh period instead of catching up. */
#define LOOP_TICKS  80u

static void Loop_Wait(void)
{
    static uint32_t next = 0;
    uint32_t now = g_ticks;

    if ((uint32_t)(now - next) < 0x80000000u && (uint32_t)(now - next) > LOOP_TICKS)
        next = now;                 /* far behind: do not run a burst of loops */
    next += LOOP_TICKS;
    while ((int32_t)(g_ticks - next) < 0)
        ;
}

/******************************************************************************/
/* ISR hand-offs (C3), run from the main loop with interrupts on. */
static void Stall_Repair(void)
{
    if (!g_stall_pending) return;
    if (Ctl.InterfaceNum)
    {
        uint8_t s = USBHSH_ClearEndpStall(Dev.bEp0MaxPks,
                                          Ctl.Interface[0].InEndpAddr[0] | 0x80);
        Ctl.Interface[0].InEndpTog[0] = 0;
        printf("[usb] IN endpoint STALL, clear %s (0x%02x)\r\n",
               s == ERR_SUCCESS ? "ok" : "failed", s);
    }
    g_stall_pending = 0;            /* the ISR polls again */
}

static void Det_Announce(void)
{
    uint8_t id = g_det_print;
    if (!id) return;
    g_det_print = 0;
    printf("[hid] live: report_id=%u, empirical layout (guessed: X/Y may be wrong)\r\n", id);
}

/******************************************************************************/
/* Commands from the PC over the CDC, one per line. */
static void Cmd_Handle(const char *line)
{
    uint32_t m;

    if (click_parse_cmd(line, &m))
    {
        g_btn_mask = m;
        g_click_reset_req = 1;      /* the ISR applies it at the next report */
        if (m == CLICK_ANY)
            printf("[btn] measuring any button (released -> pressed)\r\n");
        else
            printf("[btn] measuring button %u only\r\n", (unsigned)(__builtin_ctz(m) + 1));
    }
    else
        printf("[cmd] unknown: %s (try: BTN any, BTN 1..8)\r\n", line);
}

static void Cmd_Poll(void)
{
    static char    line[24];
    static uint8_t n = 0;
    int ch;

    while ((ch = CDC_ReadByte()) >= 0)
    {
        if (ch == '\r' || ch == '\n')
        {
            if (n) { line[n] = '\0'; Cmd_Handle(line); n = 0; }
        }
        else if (n < sizeof line - 1)
            line[n++] = (char)ch;
    }
}

/******************************************************************************/
/* Main */
int main(void)
{
    SystemCoreClockUpdate();
    Delay_Init();

    NVIC_PriorityGroupConfig(NVIC_PriorityGroup_2);

    USART_Printf_Init(115200);

    GPIO_Init_All();
    USBHS_RCC_Init();
    USBHS_Host_Init(ENABLE);

    USBFS_RCC_Init();
    USBFS_Device_Init(ENABLE);

    printf("%s\r\n", FW_VERSION);
    printf("Clk: %lu MHz, poll mode: %s\r\n",
           (unsigned long)(SystemCoreClock / 1000000), POLL_MODE_NAME);
    printf("Period and SOF lock: see the [poll] line after enumeration\r\n");
#if DETAIL_UART
    Detail_Uart_Init();
    printf("Detail: USART3 TX on PB10 at %lu bps, one packet per mouse report\r\n",
           (unsigned long)DETAIL_BAUD);
#endif

    uint8_t  need_enum   = 0;
    uint16_t retry_ticks = 0;

    printf("Enumerating...\r\n");
    uint8_t s = Enumerate_Device();
    if (s == ERR_SUCCESS)
    {
        g_click_armed = 0;
        CLICK_OUT_LOW();
#if HID_CDC_DIAG
        g_diag_ok = 0; g_diag_nak = 0; g_diag_err = 0;
        g_diag_last_err = 0; g_diag_age = 0;
        g_diag_burst = 40; g_diag_dirty = 1;
#endif
        g_det_report_id = 0; g_det_done = 0;
        g_det_saw_zero = 0; g_det_probe = 0; g_det_n = 0;
        g_motion_suppress_ticks = 400;   /* 50 ms of silent motion */
        printf("OK: %s, EP IN=0x%x, interval=%d, speed=%s\r\n",
               Ctl.Interface[0].Type == DEC_MOUSE ? "Mouse" : "Keyboard",
               Ctl.Interface[0].InEndpAddr[0],
               Ctl.Interface[0].InEndpInterval[0],
               Dev.bSpeed == USB_HIGH_SPEED ? "HS" :
               Dev.bSpeed == USB_FULL_SPEED ? "FS" : "LS");
    }
    else
    {
        /* No device, or it failed to enumerate: keep running and wait for one
           (the main loop retries) instead of hanging until a power cycle. */
        printf("No device (0x%x), waiting for one...\r\n", s);
        need_enum   = 1;
        retry_ticks = ENUM_RETRY_TICKS;
    }

    TIM2_Motion_Init(MOTION_PULSE_US);
    TIM4_Clock_Init();
    TIM3_Init_8KHz();
    if (s == ERR_SUCCESS) Poll_Sync();

    printf("Running\r\n");

    while (1)
    {
        uint8_t status = USBHSH_CheckRootHubPortStatus(Dev.bStatus);

        if (status == ROOT_DEV_DISCONNECT)
        {
            printf("Device removed\r\n");
            Dev.bStatus = ROOT_DEV_DISCONNECT;
            memset(&Dev, 0, sizeof(Dev));
            memset(&Ctl, 0, sizeof(Ctl));
            g_det_report_id = 0; g_det_done = 0;
            g_det_saw_zero = 0; g_det_probe = 0; g_det_n = 0;
#if HID_CDC_DIAG
            g_diag_burst = 0;
            g_diag_dirty = 1;
#endif
            g_button_state = 0;
            g_click_armed = 0;
            g_click_reset_req = 1;
            CLICK_OUT_LOW();

            /* Stop motion timer and force its output LOW (idle) */
            TIM2->CTLR1 &= ~TIM_CEN;
            TIM2->SWEVGR |= TIM_UG;

            need_enum   = 1;
            retry_ticks = 0;
        }
        else if (need_enum &&
                 ((status == ROOT_DEV_CONNECTED) || ((retry_ticks == 0) && Port_Attached())))
        {
            printf("Device detected, re-enumerating...\r\n");
            s = Enumerate_Device();
            if (s == ERR_SUCCESS)
            {
                need_enum = 0;
                Dev.bStatus = ROOT_DEV_SUCCESS;
                g_click_armed = 0;
                CLICK_OUT_LOW();
#if HID_CDC_DIAG
                g_diag_ok = 0; g_diag_nak = 0; g_diag_err = 0;
                g_diag_last_err = 0; g_diag_age = 0;
                g_diag_burst = 40; g_diag_dirty = 1;
#endif
                g_det_report_id = 0; g_det_done = 0;
                g_det_saw_zero = 0; g_det_probe = 0; g_det_n = 0;
                printf("Reconnected: %s\r\n",
                       Ctl.Interface[0].Type == DEC_MOUSE ? "Mouse" : "KB");
                Poll_Sync();
            }
            else
            {
                printf("Re-enum failed 0x%x, retrying...\r\n", s);
                retry_ticks = ENUM_RETRY_TICKS;
            }
        }
        if (retry_ticks) retry_ticks--;

        LED_Status_Update();
        Poll_Check();
        Cmd_Poll();
        Stall_Repair();
        Det_Announce();

        Loop_Wait();
        CDC_Flush();

#if HID_CDC_DIAG
        static uint32_t diag_tick = 0;
        static uint32_t diag_last_ms = 0xFFFFFFF0u;
        static uint8_t  diag_idle_notified = 1;
        uint8_t diag_print = 0;

        if (g_diag_dirty)
            diag_idle_notified = 0;

        /* one line when the device goes quiet (> ~100 ms without data) */
        if (!diag_idle_notified && (g_diag_age > 800))
        {
            diag_idle_notified = 1;
            g_diag_dirty = 0;
            printf("[hb] idle: ok=%lu nak=%lu err=%lu e=0x%02X "
                   "age=%lums B=%u X=%ld Y=%ld\r\n",
                   (unsigned long)g_diag_ok, (unsigned long)g_diag_nak,
                   (unsigned long)g_diag_err, g_diag_last_err,
                   (unsigned long)(g_diag_age / 8),
                   g_diag_buttons, (long)g_diag_dx, (long)g_diag_dy);
        }

        if (g_diag_dirty)
        {
            uint32_t now = diag_tick;
            uint32_t min_dt = (g_diag_burst > 0) ? 2u : 50u;  /* 20ms burst, 500ms else */
            if ((now - diag_last_ms) >= min_dt)
            {
                diag_print = 1;
                diag_last_ms = now;
            }
        }
        diag_tick++;

        if (diag_print)
        {
            uint32_t mot = g_diag_motion;
            g_diag_motion = 0;
            g_diag_dirty = 0;

            printf("[diag] A=%u C=%u B=%u X=%ld Y=%ld M=%u l=%u id=%u\r\n",
                   g_diag_armed, g_button_state, g_diag_buttons,
                   (long)g_diag_dx, (long)g_diag_dy, (unsigned)mot,
                   g_diag_len, g_diag_id);
            printf("[raw] ");
            {
                uint8_t r;
                for (r = 0; r < g_diag_len && r < HID_REPORT_BUF_LEN; r++)
                    printf("%02X ", g_diag_raw[r]);
            }
            printf("\r\n");
        }
#endif
    }
}
