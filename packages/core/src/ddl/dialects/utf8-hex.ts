/** The UTF-8 bytes of `text` in hexadecimal capitals. */
export function utf8Hex(text: string): string {
  let out = '';
  for (const one of text) {
    const code = one.codePointAt(0)!;
    const bytes =
      code < 0x80
        ? [code]
        : code < 0x800
          ? [0xc0 | (code >> 6), 0x80 | (code & 63)]
          : code < 0x10000
            ? [
                0xe0 | (code >> 12),
                0x80 | ((code >> 6) & 63),
                0x80 | (code & 63),
              ]
            : [
                0xf0 | (code >> 18),
                0x80 | ((code >> 12) & 63),
                0x80 | ((code >> 6) & 63),
                0x80 | (code & 63),
              ];
    for (const byte of bytes) {
      out += byte.toString(16).toUpperCase().padStart(2, '0');
    }
  }
  return out;
}
