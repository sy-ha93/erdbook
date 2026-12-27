import { asciiLower } from '../ddl/dialects/raw-type.js';
import type { Token } from './lexer.js';

/** Commands of SQL*Plus: each is its line, with no `;`. */
const COMMANDS: ReadonlySet<string> = new Set(
  (
    'accept archive break btitle clear col column compute conn connect def ' +
    'define desc describe disconnect exec execute exit host pause print pro ' +
    'prompt quit rem remark repfooter repheader sho show shutdown spo spool ' +
    'start startup store timing ttitle undef undefine var variable whenever'
  ).split(' '),
);

/** `SET` of SQL itself; every other one is SQL*Plus's. */
const SQL_SET = /\s*(?:constraints?|role|transaction)\b/iy;

const MADE =
  'table|index|view|sequence|trigger|function|procedure|package|type|synonym|' +
  'user|role|tablespace|directory|profile|context|library|cluster|database|' +
  'session|system|materialized|public';
/** What follows a word that starts a statement, so that it is not a name. */
const STARTS: Readonly<Record<string, RegExp>> = {
  create: new RegExp(
    String.raw`\s*(?:or\s+replace|unique|bitmap|global|private|force|noforce|no\s+force|editionable|noneditionable|immutable|blockchain|sharded|duplicated|${MADE})\b`,
    'iy',
  ),
  alter: new RegExp(String.raw`\s*(?:${MADE})\b`, 'iy'),
  drop: new RegExp(String.raw`\s*(?:${MADE})\b`, 'iy'),
  comment: /\s*on\s+(?:table|column|materialized|index|operator)\b/iy,
  grant: /\s*[a-z]/iy,
};

const FILLERS: ReadonlySet<string> = new Set([
  'or',
  'replace',
  'editionable',
  'noneditionable',
]);
/** What `CREATE` makes with PL/SQL inside, whose `;` end nothing. */
const MODULES: ReadonlySet<string> = new Set([
  'function',
  'java',
  'package',
  'procedure',
  'trigger',
]);

/**
 * Where statements of an Oracle script end: at `;`, at `/` on a line of its
 * own, and, as `DBMS_METADATA` writes no `;`, before a word at the start of
 * a line that only starts one. PL/SQL ends at its `/`, or before such a word
 * after a `;`.
 */
export class SqlplusReader {
  /** The words the statement starts with, without the fillers of `CREATE`. */
  private lead: string[] = [];
  private previous = '';
  private depth = 0;
  /** In PL/SQL: a `;` does not end the statement. */
  block = false;

  constructor(private readonly text: string) {}

  reset(): void {
    this.lead = [];
    this.previous = '';
    this.depth = 0;
    this.block = false;
  }

  private startsLine(at: number): boolean {
    let k = at - 1;
    while (this.text[k] === ' ' || this.text[k] === '\t') k -= 1;
    return k < 0 || this.text[k] === '\n';
  }

  /** The end of the line at `at`, a `/`, when nothing else is on it. */
  slashEnd(at: number): number | undefined {
    if (!this.startsLine(at)) return undefined;
    let k = at + 1;
    while (/[ \t\r]/.test(this.text[k] ?? '')) k += 1;
    return k >= this.text.length || this.text[k] === '\n' ? k : undefined;
  }

  /** Whether `token`, the first of its statement, is a command of SQL*Plus. */
  isCommand(token: Token): boolean {
    if (token.kind === 'symbol') return token.text === '@';
    if (token.kind !== 'word') return false;
    const word = asciiLower(token.text);
    if (word !== 'set') return COMMANDS.has(word);
    SQL_SET.lastIndex = token.end;
    return !SQL_SET.test(this.text);
  }

  /** Whether `token`, not the first of its statement, starts the next one. */
  starts(token: Token): boolean {
    if (token.kind !== 'word') return false;
    const word = asciiLower(token.text);
    if (!Object.hasOwn(STARTS, word) || !this.startsLine(token.start)) {
      return false;
    }
    if (this.block ? this.previous !== ';' : this.depth > 0) return false;
    // The privileges of `GRANT`, and `WITH GRANT OPTION`.
    const [first] = this.lead;
    if (first === 'grant' || first === 'revoke') {
      if (this.previous === ',' || this.previous === 'with') return false;
    }
    const next = STARTS[word]!;
    next.lastIndex = token.end;
    return next.test(this.text);
  }

  take(token: Token): void {
    this.previous = token.kind === 'quoted' ? '' : asciiLower(token.text);
    if (token.kind === 'symbol') {
      if (token.text === '(') this.depth += 1;
      else if (token.text === ')') this.depth = Math.max(this.depth - 1, 0);
    }
    if (this.lead.length >= 3 || token.kind !== 'word') return;
    if (this.lead.length === 1 && FILLERS.has(this.previous)) return;
    this.lead.push(this.previous);
    const [first, what, third] = this.lead;
    this.block ||=
      first === 'begin' ||
      first === 'declare' ||
      (first === 'create' &&
        what !== undefined &&
        (MODULES.has(what) || (what === 'type' && third === 'body')));
  }
}
