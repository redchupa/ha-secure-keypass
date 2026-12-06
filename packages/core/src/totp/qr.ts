/**
 * QR code for exporting TOTP settings to an authenticator app (KeePassXC
 * TotpExportSettingsDialog). `qrcode-generator` (MIT) builds the matrix;
 * callers draw it themselves (the frame renders an SVG path through Lit, no
 * markup strings, invariant I9).
 */
import qrcode from 'qrcode-generator';

export interface QrMatrix {
  size: number;
  isDark(row: number, column: number): boolean;
}

/** QR matrix for printable ASCII text (otpauth URIs are always ASCII). */
export function qrMatrix(text: string): QrMatrix {
  if (!/^[\x20-\x7e]*$/.test(text)) throw new RangeError('QR text must be printable ASCII');
  const qr = qrcode(0, 'M');
  qr.addData(text, 'Byte');
  qr.make();
  return { size: qr.getModuleCount(), isDark: (row, column) => qr.isDark(row, column) };
}

/**
 * QR matrix for any text, as UTF-8 bytes (M10 Wi-Fi codes: network names and
 * passwords may be Korean or carry emoji). The library's byte mode takes one
 * character per byte, so the UTF-8 bytes go in as such characters.
 */
export function qrMatrixText(text: string): QrMatrix {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  const qr = qrcode(0, 'M');
  qr.addData(binary, 'Byte');
  qr.make();
  return { size: qr.getModuleCount(), isDark: (row, column) => qr.isDark(row, column) };
}

/** SVG path data drawing every dark module as a 1×1 square (viewBox 0 0 size size). */
export function qrPath(matrix: QrMatrix): string {
  const parts: string[] = [];
  for (let row = 0; row < matrix.size; row++) {
    for (let column = 0; column < matrix.size; column++) {
      if (matrix.isDark(row, column)) parts.push(`M${column} ${row}h1v1h-1z`);
    }
  }
  return parts.join('');
}
