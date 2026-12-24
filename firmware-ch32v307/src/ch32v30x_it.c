#include "ch32v30x_it.h"
#include "wch_irq.h"

void NMI_Handler(void) WCH_IRQ;
void HardFault_Handler(void) WCH_IRQ;

void NMI_Handler(void)
{
    while (1) {}
}

void HardFault_Handler(void)
{
    NVIC_SystemReset();
    while (1) {}
}
