import { asciiUpper } from './statements.js';
import { type Cursor, isSymbol, keyword, unexpected } from './cursor.js';
import type { Token } from './lexer.js';

/** The options of a sequence that are what the server takes by itself. */
const USUAL: ReadonlySet<string> = new Set([
  'START WITH 1',
  'START WITH LIMIT VALUE',
  'INCREMENT BY 1',
  'MINVALUE 1',
  'NOMINVALUE',
  'MAXVALUE 9999999999999999999999999999',
  'NOMAXVALUE',
  'CACHE 20',
  'NOCYCLE',
  'NOORDER',
  'NOKEEP',
  'NOSCALE',
  'NOEXTEND',
  'GLOBAL',
]);

/** Words of an option, and whether a number follows. */
const OPTIONS: Readonly<
  Record<string, readonly [string | undefined, boolean]>
> = {
  start: ['with', true],
  increment: ['by', true],
  minvalue: [undefined, true],
  maxvalue: [undefined, true],
  cache: [undefined, true],
  nominvalue: [undefined, false],
  nomaxvalue: [undefined, false],
  nocache: [undefined, false],
  cycle: [undefined, false],
  nocycle: [undefined, false],
  order: [undefined, false],
  noorder: [undefined, false],
  keep: [undefined, false],
  nokeep: [undefined, false],
  scale: [undefined, false],
  noscale: [undefined, false],
  extend: [undefined, false],
  noextend: [undefined, false],
  global: [undefined, false],
  session: [undefined, false],
};

/** A token that is not in the input, apart from its neighbours. */
const made = (kind: Token['kind'], text: string): Token => ({
  kind,
  start: -2,
  end: -1,
  text,
});

/**
 * The options of an Oracle identity column after `IDENTITY`, in brackets or,
 * as `DBMS_METADATA` writes them, without: only those that are not what the
 * server takes by itself, in brackets.
 */
export function identityOptions(c: Cursor): Token[] {
  const inside = isSymbol(c.peek(), '(') ? c.group() : undefined;
  const from = inside
    ? c.reading.cursor(inside.from, inside.to, inside.close)
    : c;
  const kept: Token[] = [];
  for (;;) {
    const word = from.word();
    if (word === undefined || !Object.hasOwn(OPTIONS, word)) break;
    const [second, number] = OPTIONS[word]!;
    const words = [asciiUpper(from.next().text)];
    if (second !== undefined) words.push(asciiUpper(from.expect(second).text));
    if (number && from.word() === 'limit') {
      from.i += 1;
      from.expect('value');
      words.push('LIMIT', 'VALUE');
    } else if (number) {
      const minus = from.takeSymbol('-') !== undefined;
      const token = from.next();
      if (token.kind !== 'number') throw unexpected(token);
      words.push(`${minus ? '-' : ''}${token.text}`);
    }
    if (USUAL.has(words.join(' '))) continue;
    for (const one of words) kept.push(made('word', one));
  }
  if (inside) from.end();
  return kept.length === 0
    ? []
    : [made('symbol', '('), ...kept, made('symbol', ')')];
}

/** `GENERATED … AS IDENTITY …` of a type text, which `MODIFY` keeps without writing it. */
export function oracleIdentityOf(tokens: readonly Token[]): Token[] {
  const at = tokens.findIndex((token) => keyword(token) === 'identity');
  if (at < 0) return [];
  let from = at;
  while (from > 0 && keyword(tokens[from]) !== 'generated') from -= 1;
  return tokens.slice(from);
}
