/** SVG QR encoding for the pairing link (qrcode-generator, Apache-2.0). */
import qrcode from '../vendor/qrcode.mjs'

export function makeQrSvg(text) {
  const qr = qrcode(0, 'M')
  qr.addData(String(text), 'Byte')
  qr.make()
  return qr.createSvgTag({ cellSize: 4, margin: 16, scalable: true, alt: 'DSH OSS Mobile 配对二维码' })
}
