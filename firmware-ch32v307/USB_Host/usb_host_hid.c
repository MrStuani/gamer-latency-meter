#include "usb_host_config.h"

/*********************************************************************
 * @fn      HID_SetProtocol
 *
 * @brief   Force Boot Protocol on a HID interface.
 *
 * @param   ep0_size: endpoint 0 max packet size
 *          intf_num: interface number
 *
 * @return  ERR_SUCCESS or error code
 */
uint8_t HID_SetProtocol( uint8_t ep0_size, uint8_t intf_num )
{
    memcpy( pUSBHS_SetupRequest, SetupSetProtocol, sizeof( USB_SETUP_REQ ) );
    pUSBHS_SetupRequest->wIndex = (uint16_t)intf_num;
    return USBHSH_CtrlTransfer( ep0_size, NULL, NULL );
}

/*********************************************************************
 * @fn      HID_SetIdle
 *
 * @brief   Set HID idle rate (0 = report on change).
 *
 * @param   ep0_size: endpoint 0 max packet size
 *          intf_num: interface number
 *          duration: idle rate (0 = report only on change)
 *          reportid: report ID (0 for boot protocol)
 *
 * @return  ERR_SUCCESS or error code
 */
uint8_t HID_SetIdle( uint8_t ep0_size, uint8_t intf_num, uint8_t duration, uint8_t reportid )
{
    memcpy( pUSBHS_SetupRequest, SetupSetIdle, sizeof( USB_SETUP_REQ ) );
    pUSBHS_SetupRequest->wValue = ( (uint16_t)duration << 8 ) | reportid;
    pUSBHS_SetupRequest->wIndex = (uint16_t)intf_num;
    return USBHSH_CtrlTransfer( ep0_size, NULL, NULL );
}

/*********************************************************************
 * @fn      HID_GetReportDescr
 *
 * @brief   Fetch the HID Report Descriptor of a HID interface with a
 *          class GET_DESCRIPTOR on control EP0 (bmRequestType 0x81,
 *          bRequest 0x06, wValue 0x2200 = Report Descriptor, wIndex =
 *          interface number). Follows the pattern of USBHSH_GetConfigDescr
 *          / USBHSH_GetDeviceDescr.
 *
 * @param   ep0_size:   device endpoint 0 max packet size
 *          intf_num:   interface number (wIndex)
 *          pbuf:       output buffer
 *          wanted_len: number of bytes requested (wLength)
 *          plen:       receives the number of bytes actually read
 *
 * @return  ERR_SUCCESS or error code.
 */
uint8_t HID_GetReportDescr( uint8_t ep0_size, uint8_t intf_num, uint8_t *pbuf, uint16_t wanted_len, uint16_t *plen )
{
    uint8_t s;

    memset( pUSBHS_SetupRequest, 0, sizeof( USB_SETUP_REQ ) );
    pUSBHS_SetupRequest->bRequestType = 0x81;                        /* IN | CLASS | INTERFACE */
    pUSBHS_SetupRequest->bRequest      = USB_GET_DESCRIPTOR;         /* GET_DESCRIPTOR          */
    pUSBHS_SetupRequest->wValue        = (uint16_t)( 0x22u << 8 );   /* HID Report Descriptor   */
    pUSBHS_SetupRequest->wIndex        = (uint16_t)intf_num;
    pUSBHS_SetupRequest->wLength       = wanted_len;

    s = USBHSH_CtrlTransfer( ep0_size, pbuf, plen );
    if( s != ERR_SUCCESS )
    {
        return s;
    }
    if( ( plen != NULL ) && ( *plen > wanted_len ) )
    {
        *plen = wanted_len;
    }
    return ERR_SUCCESS;
}