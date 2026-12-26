/**
 * The QR code of an address as a small SVG picture. It is drawn on this device; the address is
 * sent nowhere. Always dark on white, so that every camera reads it, also in the dark look.
 */
import QRCodeSVG from 'qrcode-svg';

/** A `data:` address for an `<img>`; `quiet` is the white edge in squares of the code. */
export function qrCodePicture(content: string, quiet = 2): string {
	const code = new QRCodeSVG({ content, padding: quiet, width: 512, height: 512, color: 'black', background: 'white', ecl: 'M' });
	return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(code.svg())}`;
}
