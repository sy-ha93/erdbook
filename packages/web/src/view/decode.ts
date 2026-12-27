/**
 * The text of a file people save from another tool: UTF-8, UTF-16 with its
 * mark (SQL Server's scripts), or CP949 (an older Korean Windows program's).
 * `undefined` for what is none of them.
 */
export function decodeText(
  bytes: Uint8Array,
): { text: string; korean: boolean } | undefined {
  const as = (encoding: string) => {
    try {
      return new TextDecoder(encoding, { fatal: true }).decode(bytes);
    } catch {
      return undefined;
    }
  };
  const mark = `${bytes[0]},${bytes[1]}`;
  let text: string | undefined;
  let korean = false;
  if (mark === '255,254') text = as('utf-16le');
  else if (mark === '254,255') text = as('utf-16be');
  else {
    text = as('utf-8');
    if (text === undefined) {
      text = as('euc-kr');
      korean = true;
    }
  }
  return text === undefined || text.includes('\0')
    ? undefined
    : { text, korean };
}
