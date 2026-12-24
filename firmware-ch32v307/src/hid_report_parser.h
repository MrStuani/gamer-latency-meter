#ifndef __HID_REPORT_PARSER_H
#define __HID_REPORT_PARSER_H

#ifdef __cplusplus
extern "C" {
#endif

#include <stdint.h>

/* HID_ParseMouseLayout return codes (independent of the WCH ERR_* codes, so
   the parser builds without the WCH headers). */
#define HID_PARSE_OK    0
#define HID_PARSE_FAIL  1

/* Bytes of the report descriptor the firmware fetches. Long descriptors (vendor
   features first, mouse after byte 256) exist; 1 KB is static RAM, not stack. */
#define HID_RDESC_MAX   1024

/******************************************************************************/
/* Mouse layout extracted from a HID Report Descriptor.
 *
 * All offsets are in BITS, relative to byte 0 of the report. If the descriptor
 * contains a Report ID item, it is taken into account: the Report ID byte
 * shifts every bit offset by 8. */
typedef struct
{
    uint8_t report_id;              /* 0 = the report has no Report ID    */
    struct
    {
        uint8_t  valid;             /* 1 = a button block was found       */
        uint16_t bit_off;           /* bit position of the first button   */
        uint8_t  bit_size;          /* bits per button                    */
        uint8_t  count;             /* number of button bits (mask width) */
    } btn;
    struct
    {
        uint16_t bit_off;
        uint8_t  bit_size;
        uint8_t  is_signed;
    } x;
    struct
    {
        uint16_t bit_off;
        uint8_t  bit_size;
        uint8_t  is_signed;
    } y;
    uint8_t valid;                  /* 1 = X and Y both found             */
} hid_mouse_layout_t;

/******************************************************************************/
/* HID boot interface found in a Configuration Descriptor. */
#define HID_INTF_KEYBOARD  1        /* bInterfaceProtocol 1 */
#define HID_INTF_MOUSE     2        /* bInterfaceProtocol 2 */

typedef struct
{
    uint8_t  type;                  /* HID_INTF_KEYBOARD or HID_INTF_MOUSE */
    uint8_t  intf_num;              /* bInterfaceNumber                    */
    uint16_t report_desc_len;       /* wDescriptorLength, 0 if absent      */
    uint8_t  ep_addr;               /* IN endpoint number (no 0x80 bit)    */
    uint16_t ep_size;               /* wMaxPacketSize                      */
    uint8_t  ep_interval;           /* bInterval                           */
} hid_intf_t;

/******************************************************************************/
/* Extract bit_size bits from buf starting at bit_off (LSB first inside each
 * byte, little-endian across bytes). Sign-extended when is_signed.
 *
 * Light-weight on purpose (no allocation, no division, bounded loop) so it can
 * run inside the 8 kHz ISR; bit_size must be <= 31. */
static inline int32_t hid_bits( const uint8_t *buf, uint16_t bit_off, uint8_t bit_size, uint8_t is_signed )
{
    int32_t v = 0;
    uint8_t i;

    for( i = 0; ( i < bit_size ) && ( i < 32 ); i++ )
    {
        if( buf[ ( bit_off + i ) >> 3 ] & ( 1u << ( ( bit_off + i ) & 7 ) ) )
        {
            v |= ( 1u << i );
        }
    }
    if( is_signed && ( bit_size > 0 ) && ( bit_size < 32 ) &&
        ( v & ( 1 << ( bit_size - 1 ) ) ) )
    {
        v = (int32_t)( (uint32_t)v | ~( ( 1u << bit_size ) - 1u ) );
    }
    return v;
}

/******************************************************************************/
/* Function Declaration */
extern uint8_t HID_ParseMouseLayout( const uint8_t *desc, uint16_t len, hid_mouse_layout_t *out );
extern uint8_t HID_FindBootInterface( const uint8_t *cfg, uint16_t len, hid_intf_t *out );

#ifdef __cplusplus
}
#endif

#endif