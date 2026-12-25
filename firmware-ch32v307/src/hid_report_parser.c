/* Pure parser: no WCH header, no hardware access, so it also compiles on a PC
   for tests/hid_parser.test.c. The USB transfer that fetches the descriptor
   (HID_GetReportDescr) lives in usb_host_hid.c. */
#include <string.h>
#include "hid_report_parser.h"

/*********************************************************************
 * @fn      HID_ItemSigned
 *
 * @brief   Sign-extend an item's raw little-endian data according to
 *          how many data bytes the item actually carries.
 *
 * @param   data: raw item data (little-endian)
 *          dlen: 1, 2 or 4 (number of data bytes)
 *
 * @return  The value sign-extended to 32 bits.
 */
static int32_t HID_ItemSigned( uint32_t data, uint8_t dlen )
{
    switch( dlen )
    {
        case 1:  return (int8_t)data;
        case 2:  return (int16_t)data;
        default: return (int32_t)data;
    }
}

/* Per-Report-ID state. Every report starts at bit 0 of its own frame (bit 8
   when a Report ID byte leads it), so each ID keeps its own offset and its own
   button/X/Y findings; mixing them would read X from one report and Y from
   another. 16 IDs is far beyond any mouse or combo receiver seen so far. */
#define HID_MAX_REPORTS  16
#define HID_MAX_USAGES   16   /* explicit usages per Main item (ranges expanded) */
#define HID_STACK_DEPTH  4    /* Push/Pop levels */

typedef struct
{
    uint8_t            id;
    uint16_t           bit_off;   /* next free input bit inside this report */
    uint8_t            x_found;
    uint8_t            y_found;
    hid_mouse_layout_t lay;
} hid_report_state_t;

/* Returns the state of Report ID id, creating it on first use (NULL if full). */
static hid_report_state_t *HID_Report( hid_report_state_t *reps, uint8_t *n_reps, uint8_t id )
{
    uint8_t k;

    for( k = 0; k < *n_reps; k++ )
    {
        if( reps[ k ].id == id )
        {
            return &reps[ k ];
        }
    }
    if( *n_reps >= HID_MAX_REPORTS )
    {
        return NULL;
    }
    reps = &reps[ ( *n_reps )++ ];
    memset( reps, 0, sizeof( *reps ) );
    reps->id            = id;
    reps->lay.report_id = id;
    reps->bit_off       = ( id != 0 ) ? 8 : 0;   /* the Report ID byte itself */
    return reps;
}

/*********************************************************************
 * @fn      HID_ParseMouseLayout
 *
 * @brief   Parse a HID Report Descriptor (short items) and recover the
 *          bit positions of the mouse buttons, X and Y fields.
 *
 *          Item prefix: bits[7:4]=tag, bits[3:2]=type (0 Main, 1 Global,
 *          2 Local), bits[1:0]=data size (0,1,2,4 bytes). The parser
 *          tracks Usage Page, the local Usage list (reset on every Main
 *          item), Report Size/Count, Report ID and Logical Minimum
 *          (decides is_signed).
 *
 *          Only Input items (tag 0x8) occupy bits of an input report, so
 *          only they advance the offset — Output, Feature, Collection and
 *          End Collection do not. The offset is kept per Report ID. On each
 *          Input item — ignoring fields whose "constant" bit is set — it
 *          records, for the current report:
 *            - Usage Page 0x09 (Button)  -> first button block;
 *            - Usage Page 0x01, Usage 0x30 -> X;
 *            - Usage Page 0x01, Usage 0x31 -> Y.
 *
 *          The result is the first report (in descriptor order) that holds
 *          both X and Y, with the buttons of that same report. A mouse
 *          sharing a receiver with a keyboard or a media-key report is
 *          therefore found on its own Report ID.
 *
 *          A truncated descriptor stops the scan and the reports found so
 *          far are still used; if none holds X and Y the caller falls back
 *          to a fixed layout.
 *
 * @param   desc: report descriptor bytes
 *          len:  descriptor length
 *          out:  filled with the recovered layout on success
 *
 * @return  HID_PARSE_OK if one report holds X and Y (buttons are optional).
 *          HID_PARSE_FAIL otherwise.
 */
uint8_t HID_ParseMouseLayout( const uint8_t *desc, uint16_t len, hid_mouse_layout_t *out )
{
    /* static: ~450 bytes would not fit comfortably in the 2 KB stack, which
       the 8 kHz ISR shares during a re-enumeration. Called only from the main
       loop (enumeration), never from an interrupt, so it is never re-entered. */
    static hid_report_state_t reps[ HID_MAX_REPORTS ];
    /* Usages are kept as 32 bits: page << 16 | usage. A 4-byte Usage carries
       its own page (bit n of own_page); a 1- or 2-byte one takes the Usage
       Page in force. If the page changes after the last Usage and before the
       Main item ("Usage X, Usage Y, Usage Page, Input"), the short ones take
       the new page (HID 1.11, 6.2.2.8). With a Usage after the page change
       (X, Y, Usage Page Consumer, AC Pan), each keeps the page it was declared
       under. Linux does the same (hid_concatenate_last_usage_page). */
    static uint32_t usages[ HID_MAX_USAGES ];
    uint32_t own_page = 0;
    uint8_t  page_last = 0;   /* Usage Page seen after the last Usage */
    /* Push/Pop save and restore the whole global state, Report ID included. */
    static struct
    {
        uint16_t usage_page, report_size, report_count;
        int32_t  logic_min;
        hid_report_state_t *cur;
    } stack[ HID_STACK_DEPTH ];
    uint8_t  sp = 0;
    hid_report_state_t *cur;
    uint8_t  n_reps = 0;
    uint16_t i = 0;
    uint16_t usage_page = 0;
    uint8_t  n_usage = 0;
    uint32_t usage_min = 0;
    uint8_t  have_min = 0;
    uint16_t report_size = 0;
    uint16_t report_count = 0;
    int32_t  logic_min = 0;
    uint8_t  k;

    memset( out, 0, sizeof( hid_mouse_layout_t ) );
    cur = HID_Report( reps, &n_reps, 0 );   /* fields before any Report ID */

    while( i < len )
    {
        uint8_t  prefix = desc[ i ];
        uint8_t  btype  = ( prefix >> 2 ) & 0x03;
        uint8_t  btag   = prefix >> 4;
        uint8_t  dlen;
        uint32_t data = 0;

        if( prefix == 0xFE ) /* long item: 0xFE, bDataSize, bLongItemTag, data[..] */
        {
            if( i + 1 >= len )
            {
                break;
            }
            i += 3 + desc[ i + 1 ];
            continue;
        }

        dlen = ( prefix & 0x03 );
        if( dlen == 3 )
        {
            dlen = 4;
        }
        if( (uint16_t)( i + 1 + dlen ) > len )
        {
            /* Item cut short. The firmware reads at most HID_RDESC_MAX bytes
               of the descriptor, so a longer one ends here: keep what was found. */
            break;
        }
        for( k = 0; k < dlen; k++ )
        {
            data |= (uint32_t)desc[ i + 1 + k ] << ( 8 * k );
        }

        if( btype == 0x01 ) /* Global item */
        {
            switch( btag )
            {
                case 0x0: /* Usage Page */
                    usage_page = (uint16_t)data;
                    page_last  = 1;
                    break;
                case 0x1: /* Logical Minimum */
                    logic_min = HID_ItemSigned( data, dlen );
                    break;
                case 0x7: /* Report Size */
                    report_size = (uint16_t)data;
                    break;
                case 0x8: /* Report ID: switch to that report's own offset */
                    cur = HID_Report( reps, &n_reps, (uint8_t)data );
                    break;
                case 0x9: /* Report Count */
                    report_count = (uint16_t)data;
                    break;
                case 0xA: /* Push */
                    if( sp < HID_STACK_DEPTH )
                    {
                        stack[ sp ].usage_page   = usage_page;
                        stack[ sp ].report_size  = report_size;
                        stack[ sp ].report_count = report_count;
                        stack[ sp ].logic_min    = logic_min;
                        stack[ sp ].cur          = cur;
                        sp++;
                    }
                    break;
                case 0xB: /* Pop */
                    if( sp > 0 )
                    {
                        sp--;
                        usage_page   = stack[ sp ].usage_page;
                        page_last    = 1;
                        report_size  = stack[ sp ].report_size;
                        report_count = stack[ sp ].report_count;
                        logic_min    = stack[ sp ].logic_min;
                        cur          = stack[ sp ].cur;
                    }
                    break;
                default:
                    break;
            }
        }
        else if( btype == 0x02 ) /* Local item */
        {
            uint32_t u = ( dlen == 4 ) ? data : ( ( (uint32_t)usage_page << 16 ) | ( data & 0xFFFFu ) );

            if( ( btag == 0x0 ) && ( n_usage < HID_MAX_USAGES ) ) /* Usage */
            {
                if( dlen == 4 )
                {
                    own_page |= 1ul << n_usage;
                }
                usages[ n_usage++ ] = u;
                page_last = 0;
            }
            else if( btag == 0x1 ) /* Usage Minimum */
            {
                usage_min = u;
                have_min  = 1;
            }
            else if( ( btag == 0x2 ) && have_min ) /* Usage Maximum: expand the range */
            {
                uint32_t v;
                /* the range is on the page of its Maximum */
                for( v = ( u & 0xFFFF0000u ) | ( usage_min & 0xFFFFu ); ( v <= u ) && ( n_usage < HID_MAX_USAGES ); v++ )
                {
                    if( dlen == 4 )
                    {
                        own_page |= 1ul << n_usage;
                    }
                    usages[ n_usage++ ] = v;
                }
                have_min  = 0;
                page_last = 0;
            }
        }
        else if( btype == 0x00 ) /* Main item */
        {
            for( k = 0; page_last && ( k < n_usage ); k++ )
            {
                if( !( own_page & ( 1ul << k ) ) )
                {
                    usages[ k ] = ( (uint32_t)usage_page << 16 ) | ( usages[ k ] & 0xFFFFu );
                }
            }
            if( ( btag == 0x8 ) && ( cur != NULL ) ) /* Input */
            {
                uint8_t  constant = ( dlen ? desc[ i + 1 ] : 0 ) & 0x01;
                uint32_t next = (uint32_t)cur->bit_off + (uint32_t)report_size * report_count;
                uint16_t f;

                if( next > 0xFFFFu )
                {
                    return HID_PARSE_FAIL;   /* absurd size: not a real mouse */
                }

                /* Only the first HID_MAX_USAGES fields can carry an explicit
                   Usage (that is all the list holds); a button block is
                   recognised by its first field: the Button page in force, or
                   a first usage on that page. */
                uint8_t buttons = ( usage_page == 0x09 ) || ( n_usage && ( ( usages[ 0 ] >> 16 ) == 0x09 ) );
                for( f = 0; ( f < report_count ) && ( f < HID_MAX_USAGES ) && !constant; f++ )
                {
                    uint16_t field_off = cur->bit_off + (uint16_t)( f * report_size );
                    uint32_t u = ( f < n_usage ) ? usages[ f ] : 0;

                    if( buttons )
                    {
                        if( !cur->lay.btn.valid )
                        {
                            cur->lay.btn.valid    = 1;
                            cur->lay.btn.bit_off  = cur->bit_off;
                            cur->lay.btn.bit_size = ( report_size > 31 ) ? 31 : (uint8_t)report_size;
                            cur->lay.btn.count    = ( report_count > 31 ) ? 31 : (uint8_t)report_count;
                        }
                        break;
                    }
                    if( ( u == 0x00010030u ) && !cur->x_found )
                    {
                        cur->lay.x.bit_off   = field_off;
                        cur->lay.x.bit_size  = (uint8_t)report_size;
                        cur->lay.x.is_signed = ( logic_min < 0 );
                        cur->x_found = 1;
                    }
                    else if( ( u == 0x00010031u ) && !cur->y_found )
                    {
                        cur->lay.y.bit_off   = field_off;
                        cur->lay.y.bit_size  = (uint8_t)report_size;
                        cur->lay.y.is_signed = ( logic_min < 0 );
                        cur->y_found = 1;
                    }
                }
                cur->bit_off = (uint16_t)next;
            }
            own_page = 0;
            n_usage  = 0; /* local usages are reset on every Main item */
            have_min = 0;
        }

        i += 1 + dlen;
    }

    for( k = 0; k < n_reps; k++ )
    {
        if( reps[ k ].x_found && reps[ k ].y_found )
        {
            *out = reps[ k ].lay;
            out->valid = 1;
            return HID_PARSE_OK;
        }
    }
    return HID_PARSE_FAIL;
}

/*********************************************************************
 * @fn      HID_ReadInterface
 *
 * @brief   Read the HID descriptor and the first IN endpoint that follow
 *          the interface descriptor at cfg[i], up to the next interface.
 *
 * @return  1 if an IN endpoint was found (out filled), 0 otherwise.
 */
static uint8_t HID_ReadInterface( const uint8_t *cfg, uint16_t len, uint16_t i, hid_intf_t *out )
{
    uint16_t j = i + cfg[ i ];

    memset( out, 0, sizeof( *out ) );
    out->type     = cfg[ i + 7 ];   /* bInterfaceProtocol */
    out->intf_num = cfg[ i + 2 ];   /* bInterfaceNumber   */

    while( j + 1 < len )
    {
        uint8_t elen  = cfg[ j ];
        uint8_t etype = cfg[ j + 1 ];

        if( ( elen == 0 ) || ( j + elen > len ) || ( etype == 0x04 ) )
        {
            break;
        }
        if( ( etype == 0x21 ) && ( elen >= 9 ) )   /* HID descriptor */
        {
            /* bLength, bType, bcdHID(2), bCountry, bNumDescriptors,
               bClassDescType(0x22), wDescriptorLength(2): bytes 7 and 8. */
            out->report_desc_len = (uint16_t)cfg[ j + 7 ] | ( (uint16_t)cfg[ j + 8 ] << 8 );
        }
        else if( ( etype == 0x05 ) && ( elen >= 7 ) && ( cfg[ j + 2 ] & 0x80 ) )   /* IN endpoint */
        {
            out->ep_addr     = cfg[ j + 2 ] & 0x0F;
            out->ep_size     = (uint16_t)cfg[ j + 4 ] | ( (uint16_t)cfg[ j + 5 ] << 8 );
            out->ep_interval = cfg[ j + 6 ];
            return 1;
        }
        j += elen;
    }
    return 0;
}

/*********************************************************************
 * @fn      HID_FindBootInterface
 *
 * @brief   Pick the HID boot interface to poll from a Configuration
 *          Descriptor. A mouse is preferred: a combo receiver often lists
 *          its keyboard first, and taking the first match would measure
 *          the keyboard. Without a usable mouse, the first keyboard is
 *          returned. Only interfaces with an IN endpoint count.
 *
 * @param   cfg: configuration descriptor bytes (with its sub-descriptors)
 *          len: number of bytes in cfg
 *          out: filled with the chosen interface on success
 *
 * @return  HID_PARSE_OK or HID_PARSE_FAIL (no usable boot interface).
 */
uint8_t HID_FindBootInterface( const uint8_t *cfg, uint16_t len, hid_intf_t *out )
{
    hid_intf_t cand, keyb;
    uint8_t    have_keyb = 0;
    uint16_t   i = 0;

    memset( out, 0, sizeof( *out ) );
    memset( &keyb, 0, sizeof( keyb ) );

    while( i + 1 < len )
    {
        uint8_t dlen  = cfg[ i ];
        uint8_t dtype = cfg[ i + 1 ];

        if( ( dlen == 0 ) || ( i + dlen > len ) )
        {
            break;
        }
        if( ( dtype == 0x04 ) && ( dlen >= 9 ) && ( cfg[ i + 5 ] == 0x03 ) &&   /* HID class */
            ( ( cfg[ i + 7 ] == HID_INTF_MOUSE ) || ( cfg[ i + 7 ] == HID_INTF_KEYBOARD ) ) &&
            HID_ReadInterface( cfg, len, i, &cand ) )
        {
            if( cand.type == HID_INTF_MOUSE )
            {
                *out = cand;
                return HID_PARSE_OK;
            }
            if( !have_keyb )
            {
                keyb = cand;
                have_keyb = 1;
            }
        }
        i += dlen;
    }

    if( have_keyb )
    {
        *out = keyb;
        return HID_PARSE_OK;
    }
    return HID_PARSE_FAIL;
}
