import { asciiLower } from '../ddl/dialects/raw-type.js';
import type { Token } from './lexer.js';

/** What SQLite reads its own way (`docs/specs/ddl-sqlite-import.md`). */

const keyword = (token: Token | undefined): string | undefined =>
  token?.kind === 'word' ? asciiLower(token.text) : undefined;

const isSymbol = (token: Token | undefined, symbol: string): boolean =>
  token?.kind === 'symbol' && token.text === symbol;

/**
 * Whether a `;` ends the statement: inside `CREATE TRIGGER … BEGIN …; END;`
 * only the one after `; END` does.
 */
export class TriggerReader {
  /** The first words of the statement, as far as they can be `CREATE [TEMP] TRIGGER`. */
  private head: string[] = [];
  private trigger = false;
  private before: Token | undefined;
  private last: Token | undefined;

  take(token: Token): void {
    this.before = this.last;
    this.last = token;
    if (this.head.length < 3) {
      this.head.push(keyword(token) ?? '');
      this.trigger = /^create (?:temp |temporary )?trigger$/.test(
        this.head.join(' '),
      );
      if (this.trigger) this.head.length = 3;
    }
  }

  get inside(): boolean {
    return (
      this.trigger &&
      !(keyword(this.last) === 'end' && isSymbol(this.before, ';'))
    );
  }

  reset(): void {
    this.head = [];
    this.trigger = false;
    this.before = undefined;
    this.last = undefined;
  }
}

/** The words a string after them is a name. */
const BEFORE_NAMES: ReadonlySet<string> = new Set([
  'add',
  'column',
  'constraint',
  'exists',
  'index',
  'on',
  'references',
  'table',
]);

const CONSTRAINTS: ReadonlySet<string> = new Set([
  'check',
  'constraint',
  'foreign',
  'primary',
  'unique',
]);

/** The words after `DEFAULT` that are no text. */
const VALUES: ReadonlySet<string> = new Set([
  'current_date',
  'current_time',
  'current_timestamp',
  'false',
  'null',
  'true',
]);

const asString = (token: Token, value: string): Token => ({
  ...token,
  kind: 'string',
  value,
  text: `'${value.replaceAll("'", "''")}'`,
});

/**
 * The tokens of a statement as the grammar wants them: `'t'` where a name
 * stands is a name, `"x"` and a bare word after `DEFAULT` are texts, and the
 * comma SQLite lets out between two table constraints is there.
 */
export function tidySqlite(tokens: readonly Token[]): Token[] {
  const out: Token[] = [];
  const table = tokens.some((token, k) => k < 4 && keyword(token) === 'table');
  /** Per open bracket: whether names stand in it. */
  const lists: boolean[] = [];
  /** In the element of `CREATE TABLE`: it is a constraint, whose brackets were closed. */
  let constraint = false;
  let closed = false;
  tokens.forEach((token, k) => {
    const prev = out.at(-1);
    const word = keyword(prev);
    // Not that of `ON DELETE SET DEFAULT`.
    const value = word === 'default' && keyword(out.at(-2)) !== 'set';
    const starts = isSymbol(prev, '(') || isSymbol(prev, ',');
    const own = keyword(token);
    if (table && lists.length === 1) {
      if (starts) {
        constraint = own !== undefined && CONSTRAINTS.has(own);
        closed = false;
      } else if (
        constraint &&
        closed &&
        own !== undefined &&
        CONSTRAINTS.has(own)
      ) {
        out.push({
          kind: 'symbol',
          start: token.start,
          end: token.start,
          text: ',',
        });
        closed = false;
      }
    }
    if (isSymbol(token, '(')) {
      lists.push(
        lists.length === 0 ||
          word === 'key' ||
          word === 'unique' ||
          keyword(out.at(-2)) === 'references',
      );
    } else if (isSymbol(token, ')')) {
      lists.pop();
      if (lists.length === 1) closed = true;
    } else if (
      token.kind === 'string' &&
      ((word !== undefined && BEFORE_NAMES.has(word)) ||
        isSymbol(prev, '.') ||
        (starts && lists.at(-1) === true))
    ) {
      out.push({ ...token, kind: 'quoted' });
      return;
    } else if (
      token.kind === 'quoted' &&
      (value ||
        (isSymbol(prev, '(') &&
          keyword(out.at(-2)) === 'default' &&
          isSymbol(tokens[k + 1], ')')))
    ) {
      out.push(asString(token, token.value!));
      return;
    } else if (
      value &&
      own !== undefined &&
      !VALUES.has(own) &&
      !/^(?:x'|[0-9])/.test(own)
    ) {
      out.push(asString(token, token.text));
      return;
    }
    out.push(token);
  });
  return out;
}
