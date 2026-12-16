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
    hid_report_state_t *cur;
    uint8_t  n_reps = 0;
    uint16_t i = 0;
    uint16_t usage_page = 0;
    uint16_t usages[ 8 ];
    uint8_t  n_usage = 0;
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
            /* Item cut short. The firmware reads at most 256 bytes of the
               descriptor, so a long one ends here: keep what was found. */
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
                default:
                    break;
            }
        }
        else if( btype == 0x02 ) /* Local item */
        {
            if( ( btag == 0x0 ) && ( n_usage < 8 ) ) /* Usage */
            {
                usages[ n_usage++ ] = (uint16_t)data;
            }
        }
        else if( btype == 0x00 ) /* Main item */
        {
            if( ( btag == 0x8 ) && ( cur != NULL ) ) /* Input */
            {
                uint8_t  constant = ( dlen ? desc[ i + 1 ] : 0 ) & 0x01;
                uint32_t next = (uint32_t)cur->bit_off + (uint32_t)report_size * report_count;
                uint16_t f;

                if( next > 0xFFFFu )
                {
                    return HID_PARSE_FAIL;   /* absurd size: not a real mouse */
                }

                /* Only the first 8 fields can carry an explicit Usage (that
                   is all the Usage list holds); a button block is recognised
                   by its first field. */
                for( f = 0; ( f < report_count ) && ( f < 8 ) && !constant; f++ )
                {
                    uint16_t field_off = cur->bit_off + (uint16_t)( f * report_size );
                    uint16_t u = ( f < n_usage ) ? usages[ f ] : 0;

                    if( usage_page == 0x09 )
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
                    if( ( usage_page == 0x01 ) && ( u == 0x30 ) && !cur->x_found )
                    {
                        cur->lay.x.bit_off   = field_off;
                        cur->lay.x.bit_size  = (uint8_t)report_size;
                        cur->lay.x.is_signed = ( logic_min < 0 );
                        cur->x_found = 1;
                    }
                    else if( ( usage_page == 0x01 ) && ( u == 0x31 ) && !cur->y_found )
                    {
                        cur->lay.y.bit_off   = field_off;
                        cur->lay.y.bit_size  = (uint8_t)report_size;
                        cur->lay.y.is_signed = ( logic_min < 0 );
                        cur->y_found = 1;
                    }
                }
                cur->bit_off = (uint16_t)next;
            }
            n_usage = 0; /* local usages are reset on every Main item */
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
