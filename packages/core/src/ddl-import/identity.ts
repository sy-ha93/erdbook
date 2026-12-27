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

/** The parts of an Oracle column's type text, which `MODIFY` changes apart. */
interface TypeParts {
  type: Token[];
  /** `INVISIBLE`; `null` for `VISIBLE`. */
  hidden?: Token | null;
  /** `GENERATED …` or `AS (…)`: an identity or the expression of a virtual column. */
  made: Token[];
}

function partsOf(tokens: readonly Token[]): TypeParts {
  const parts: TypeParts = { type: [], made: [] };
  let depth = 0;
  for (let k = 0; k < tokens.length; k += 1) {
    const token = tokens[k]!;
    const word = depth === 0 ? keyword(token) : undefined;
    if (word === 'generated' || word === 'as') {
      parts.made = tokens.slice(k);
      break;
    }
    if (word === 'invisible') parts.hidden = token;
    else if (word === 'visible') parts.hidden = null;
    else {
      if (isSymbol(token, '(')) depth += 1;
      else if (isSymbol(token, ')')) depth -= 1;
      parts.type.push(token);
    }
  }
  return parts;
}

/** Words of a column that are not its type. */
const NO_TYPE: ReadonlySet<string> = new Set([
  'collate',
  'decrypt',
  'encrypt',
  'sort',
]);

/** The type text `before` after `MODIFY` with `next`, or the word of it that is not read. */
export function modifiedType(
  before: readonly Token[],
  next: readonly Token[],
): Token[] | string {
  const old = partsOf(before);
  const now = partsOf(next);
  const [first, second] = now.type;
  const word = keyword(first);
  if (word !== undefined && NO_TYPE.has(word)) return asciiUpper(word);
  const drops = word === 'drop' && keyword(second) === 'identity';
  const type = drops || now.type.length === 0 ? old.type : now.type;
  const hidden = now.hidden === undefined ? old.hidden : now.hidden;
  const generated = drops ? [] : now.made.length > 0 ? now.made : old.made;
  return [...type, ...(hidden ? [hidden] : []), ...generated];
}

/** Whether a type text counts by itself. */
export const hasIdentity = (tokens: readonly Token[]): boolean =>
  tokens.some((token) => keyword(token) === 'identity');
