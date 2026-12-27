import { asciiLower, trimSpaces } from '../ddl/dialects/raw-type.js';
import { BatchReader } from './batch.js';
import { TriggerReader } from './sqlite.js';
import { SqlplusReader } from './sqlplus.js';
import type { DdlImportDialect } from './types.js';

/**
 * A token of appendix A.1. `line` is a statement of one line: a psql meta
 * command or a mysql `DELIMITER` line.
 */
export type TokenKind =
  'word' | 'quoted' | 'string' | 'number' | 'symbol' | 'line';

export interface Token {
  kind: TokenKind;
  /** Offsets in the text without its byte order mark; `end` is after the token. */
  start: number;
  end: number;
  /** The source text of the token. */
  text: string;
  /**
   * `quoted`: the name. `string`: the value, or none for an escape
   * literal that cannot be read (appendix A.1).
   */
  value?: string;
  /** SQLite: the comment after it on its line. */
  comment?: string;
}

/** What was left open at the end of the text (FR-02). */
export type Unclosed =
  'string' | 'quoted identifier' | 'comment' | 'dollar-quoted string';

/** Why `next` gave no token. */
export type LexStop =
  | { kind: 'end' }
  | { kind: 'eof' }
  | { kind: 'unterminated'; what: Unclosed; at: number };

const isSpace = (c: number): boolean => c === 0x20 || (c >= 0x09 && c <= 0x0d);
const isDigit = (c: number): boolean => c >= 0x30 && c <= 0x39;
const isWordStart = (c: number): boolean =>
  (c >= 0x41 && c <= 0x5a) ||
  (c >= 0x61 && c <= 0x7a) ||
  c === 0x5f ||
  c >= 0x80;
/** A character that continues a word (appendix A.1): also U+0080 and above, and `$`. */
export const isWordPart = (c: number): boolean =>
  isWordStart(c) || isDigit(c) || c === 0x24;
/** `@` and `#`: SQL Server's variables and temporary tables, and any place in a name. */
const isSqlServerSign = (c: number): boolean => c === 0x40 || c === 0x23;
const isOctal = (c: number): boolean => c >= 0x30 && c <= 0x37;
const hexValue = (c: number): number =>
  isDigit(c)
    ? c - 0x30
    : c >= 0x41 && c <= 0x46
      ? c - 0x37
      : c >= 0x61 && c <= 0x66
        ? c - 0x57
        : -1;

/** The mysql escapes of appendix A.1 that are not the character itself. */
const MYSQL_ESCAPES: Readonly<Record<string, string>> = {
  '0': '\u0000',
  b: '\b',
  n: '\n',
  r: '\r',
  t: '\t',
  Z: '\u001a',
  '%': '\\%',
  _: '\\_',
};

/** The escape literal escapes of appendix A.1 for `b`, `f`, `n`, `r`, `t`. */
const PG_ESCAPES: Readonly<Record<string, string>> = {
  b: '\b',
  f: '\f',
  n: '\n',
  r: '\r',
  t: '\t',
};

/**
 * The lexer of appendix A.1 for one dialect. `next` gives the tokens of the
 * current statement one at a time and `undefined` at its end; `stop` then
 * says why. After `end`, `next` reads the next statement. It never throws,
 * keeps no token and runs in time linear in the text.
 */
export class Lexer {
  private pos = 0;
  /** No token yet in the current statement. */
  private first = true;
  /** The current statement is over after the line token just given. */
  private lineDone = false;
  /** The end text of mysql (`DELIMITER`) and where it occurs. */
  private delimiter = ';';
  /** The end text can start inside a number: it starts with a character a number holds. */
  private inNumbers = false;
  private numberLooked = 0;
  private matcher: DelimiterMatcher;
  /** Where the open mysql conditional comment starts, or -1. */
  private conditional = -1;
  private stopped: LexStop = { kind: 'end' };
  private readonly mysql: boolean;
  private readonly postgresql: boolean;
  /** SQL Server only: where a statement ends without a `;`. */
  private readonly batch?: BatchReader;
  /** Oracle only: the same, and the commands of SQL*Plus. */
  private readonly sqlplus?: SqlplusReader;
  /** SQLite only: the statements inside a trigger. */
  private readonly trigger?: TriggerReader;
  /** SQLite: the token a comment on its line is of, and where that comment goes on. */
  private commented: Token | undefined;
  private commentLine = -1;

  constructor(
    private readonly text: string,
    dialect: DdlImportDialect,
  ) {
    this.mysql = dialect === 'mysql';
    this.postgresql = dialect === 'postgresql';
    if (dialect === 'sqlserver') this.batch = new BatchReader(text);
    if (dialect === 'oracle') this.sqlplus = new SqlplusReader(text);
    if (dialect === 'sqlite') this.trigger = new TriggerReader();
    this.matcher = new DelimiterMatcher(text, ';', 0);
  }

  /** The characters the delimiter matcher has compared so far: at most about twice the text (FR-15). */
  get delimiterSteps(): number {
    return this.matcher.steps;
  }

  /** The characters number lexing has looked at: at most about the text (FR-15). */
  get numberSteps(): number {
    return this.numberLooked;
  }

  /** Why the last `next` gave no token. */
  get stop(): LexStop {
    return this.stopped;
  }

  /** The next token of the current statement, or `undefined` at its end. */
  next(): Token | undefined {
    if (this.lineDone) {
      this.lineDone = false;
      return this.end();
    }
    if (!this.skipTrivia()) return undefined;
    const text = this.text;
    if (this.pos >= text.length) {
      this.stopped =
        this.conditional >= 0
          ? { kind: 'unterminated', what: 'comment', at: this.conditional }
          : { kind: 'eof' };
      return undefined;
    }
    if (this.mysql) {
      if (this.atDelimiter(this.pos)) {
        this.pos += this.delimiter.length;
        return this.end();
      }
    } else {
      const c = text.charCodeAt(this.pos);
      if (
        c === 0x3b &&
        !this.batch?.wholeBatch &&
        !this.sqlplus?.block &&
        !this.trigger?.inside
      ) {
        this.pos += 1;
        return this.end();
      }
      // The commands of psql and of the `sqlite3` program.
      if (
        this.first &&
        ((c === 0x5c && this.postgresql) || (c === 0x2e && this.trigger))
      )
        return this.lineToken(this.pos);
      const slash = c === 0x2f ? this.sqlplus?.slashEnd(this.pos) : undefined;
      if (slash !== undefined) {
        this.pos = slash;
        return this.end();
      }
    }
    const token = this.token();
    if (!token) return undefined;
    if (this.trigger) {
      this.trigger.take(token);
      this.commented = token;
      this.commentLine = -1;
    }
    if (this.sqlplus) {
      if (this.first && this.sqlplus.isCommand(token)) {
        return this.lineToken(token.start);
      }
      if (!this.first && this.sqlplus.starts(token)) {
        this.pos = token.start;
        return this.end();
      }
      this.sqlplus.take(token);
    }
    if (this.batch) {
      const separator = this.batch.separatorEnd(token);
      if (separator !== undefined) {
        this.pos = separator;
        return this.end();
      }
      if (!this.first && this.batch.starts(token)) {
        this.pos = token.start;
        return this.end();
      }
      this.batch.take(token);
    }
    if (
      this.mysql &&
      this.first &&
      token.kind === 'word' &&
      asciiLower(token.text) === 'delimiter'
    ) {
      const line = this.lineToken(token.start);
      const next = trimSpaces(text.slice(token.end, line.end));
      if (next !== '') {
        this.delimiter = next;
        this.inNumbers = /^[0-9.eE+-]/.test(next);
        this.matcher = new DelimiterMatcher(
          text,
          next,
          line.end,
          this.matcher.steps,
        );
      }
      return line;
    }
    this.first = false;
    return token;
  }

  /**
   * After the `;` of `COPY … FROM stdin`, skips its data: the lines up to and
   * with the one that is only `\.` (or `\.` and a carriage return. D-06),
   * or to the end of the text. The rest of the line of the `;` is data too.
   */
  skipCopyData(): void {
    const text = this.text;
    let lf = text.indexOf('\n', this.pos);
    while (lf >= 0) {
      const start = lf + 1;
      lf = text.indexOf('\n', start);
      const end = lf < 0 ? text.length : lf;
      const length = end - start;
      if (
        (length === 2 ||
          (length === 3 && text.charCodeAt(start + 2) === 0x0d)) &&
        text.charCodeAt(start) === 0x5c &&
        text.charCodeAt(start + 1) === 0x2e
      ) {
        this.pos = end;
        return;
      }
    }
    this.pos = text.length;
  }

  private end(): undefined {
    this.batch?.reset();
    this.sqlplus?.reset();
    this.trigger?.reset();
    this.commented = undefined;
    this.first = true;
    this.stopped = { kind: 'end' };
    return undefined;
  }

  private unclosed(what: Unclosed, at: number): undefined {
    this.pos = this.text.length;
    // An open conditional comment started before the thing inside it (FR-02: the first place wins).
    this.stopped = {
      kind: 'unterminated',
      what: this.conditional >= 0 ? 'comment' : what,
      at: this.conditional >= 0 ? this.conditional : at,
    };
    return undefined;
  }

  private atDelimiter(at: number): boolean {
    return this.matcher.at(at);
  }

  /**
   * Whether mysql's end text does not start at `at`: it ends a statement
   * anywhere outside quotes and comments, inside a word, a number or `::`
   * too (FR-02). The places asked go forward, as the matcher needs.
   */
  private free(at: number): boolean {
    return !(this.mysql && this.atDelimiter(at));
  }

  /** Whether `at` can continue a word or a number (mysql's end text stops it). */
  private wordPartAt(at: number): boolean {
    if (at >= this.text.length) return false;
    const c = this.text.charCodeAt(at);
    return (
      (isWordPart(c) ||
        (this.batch !== undefined && isSqlServerSign(c)) ||
        (this.sqlplus !== undefined && c === 0x23)) &&
      this.free(at)
    );
  }

  /** Whether `at` is a digit of a number (mysql's end text stops it). */
  private digitAt(at: number): boolean {
    return isDigit(this.text.charCodeAt(at)) && this.free(at);
  }

  /** From `start` to the end of its line (without the LF): a statement of its own. */
  private lineToken(start: number): Token {
    const lf = this.text.indexOf('\n', start);
    const end = lf < 0 ? this.text.length : lf;
    this.pos = end;
    this.first = false;
    this.lineDone = true;
    return { kind: 'line', start, end, text: this.text.slice(start, end) };
  }

  /** Skips white space and comments; `false` when a comment is not closed. */
  private skipTrivia(): boolean {
    const text = this.text;
    const length = text.length;
    while (this.pos < length) {
      const at = this.pos;
      const c = text.charCodeAt(at);
      if (isSpace(c)) {
        this.pos += 1;
        continue;
      }
      const d = text.charCodeAt(at + 1);
      if (c === 0x2d && d === 0x2d) {
        const e = text.charCodeAt(at + 2);
        if (!this.mysql || at + 2 >= length || e < 0x20 || isSpace(e)) {
          this.skipLine();
          this.keepComment(at, this.pos);
          continue;
        }
        return true;
      }
      if (c === 0x23 && this.mysql) {
        this.skipLine();
        continue;
      }
      if (c === 0x2f && d === 0x2a) {
        if (this.mysql && this.skipConditionalMark(at)) continue;
        if (!this.skipBlockComment(at)) return false;
        this.keepComment(at, this.pos);
        continue;
      }
      if (this.mysql && this.conditional >= 0 && c === 0x2a && d === 0x2f) {
        this.pos += 2;
        this.conditional = -1;
        continue;
      }
      return true;
    }
    return true;
  }

  /**
   * SQLite has no other place for a comment, and keeps these. `text[at..end)`
   * is one: the first on the line of the token before it is of that token;
   * lines of `--` and three spaces below go on with it, as the export writes them.
   */
  private keepComment(at: number, end: number): void {
    const token = this.commented;
    if (token === undefined) return;
    const { text } = this;
    const block = text.charCodeAt(at) === 0x2f;
    const said = text.slice(at + 2, block ? end - 2 : end);
    if (this.commentLine >= 0) {
      const line = said.trimEnd();
      if (
        !block &&
        (line === '' || line.startsWith('   ')) &&
        trimSpaces(text.slice(this.commentLine, at)) === ''
      ) {
        token.comment += `\n${line.slice(3)}`;
        this.commentLine = end;
      } else this.commented = undefined;
      return;
    }
    if (/[\r\n]/.test(text.slice(token.end, at)) || /[\r\n]./s.test(said)) {
      this.commented = undefined;
      return;
    }
    token.comment = said.trim();
    if (block) this.commented = undefined;
    else this.commentLine = end;
  }

  private skipLine(): void {
    const lf = this.text.indexOf('\n', this.pos);
    this.pos = lf < 0 ? this.text.length : lf + 1;
  }

  /** `/*!` or `/*M!` and its digits are white space; the comment stays open (D-06: one level). */
  private skipConditionalMark(at: number): boolean {
    const text = this.text;
    let p = at + 2;
    if (text.charCodeAt(p) === 0x4d) p += 1;
    if (text.charCodeAt(p) !== 0x21) return false;
    p += 1;
    while (p < text.length && isDigit(text.charCodeAt(p))) p += 1;
    if (this.conditional < 0) this.conditional = at;
    this.pos = p;
    return true;
  }

  /** A block comment from `at`; postgresql's nest. `false` when not closed. */
  private skipBlockComment(at: number): boolean {
    const text = this.text;
    const length = text.length;
    let depth = 1;
    let p = at + 2;
    while (p < length) {
      const c = text.charCodeAt(p);
      const d = text.charCodeAt(p + 1);
      if (c === 0x2a && d === 0x2f) {
        p += 2;
        depth -= 1;
        if (depth === 0) {
          this.pos = p;
          return true;
        }
      } else if (
        c === 0x2f &&
        d === 0x2a &&
        !this.mysql &&
        !this.sqlplus &&
        !this.trigger
      ) {
        p += 2;
        depth += 1;
      } else {
        p += 1;
      }
    }
    if (this.trigger) {
      // The end of the text closes it.
      this.pos = length;
      return true;
    }
    this.unclosed('comment', at);
    return false;
  }

  /** The token at `pos` (not white space, a comment or the end of a statement). */
  private token(): Token | undefined {
    const text = this.text;
    const start = this.pos;
    const c = text.charCodeAt(start);
    if (c === 0x27) return this.quotedText(start, start, 0x27, 'string');
    if (c === 0x22) {
      return this.mysql
        ? this.quotedText(start, start, 0x22, 'string')
        : this.quotedText(start, start, 0x22, 'quoted');
    }
    if (c === 0x60 && (this.mysql || this.trigger)) {
      return this.quotedText(start, start, 0x60, 'quoted');
    }
    if (c === 0x5b && (this.batch || this.trigger)) {
      return this.quotedText(start, start, 0x5d, 'quoted');
    }
    if (
      (this.batch || this.sqlplus) &&
      (c === 0x4e || c === 0x6e) &&
      text.charCodeAt(start + 1) === 0x27
    ) {
      return this.quotedText(start, start + 1, 0x27, 'string');
    }
    if (
      this.trigger &&
      (c === 0x58 || c === 0x78) &&
      text.charCodeAt(start + 1) === 0x27
    ) {
      // Bytes: written as they are.
      const bytes = this.quotedText(start, start + 1, 0x27, 'string');
      return bytes && this.made('word', start, bytes.end);
    }
    if (this.sqlplus) {
      const quoted = this.alternativeQuote(start);
      if (quoted !== null) return quoted;
    }
    if (c === 0x24 && this.postgresql) {
      const dollar = this.dollarQuote(start);
      if (dollar !== null) return dollar;
    }
    if (isWordStart(c) || (this.batch && isSqlServerSign(c))) {
      let p = start + 1;
      while (this.wordPartAt(p)) p += 1;
      if (
        this.postgresql &&
        p === start + 1 &&
        (c === 0x45 || c === 0x65) &&
        text.charCodeAt(p) === 0x27
      ) {
        return this.escapeLiteral(start);
      }
      return this.made('word', start, p);
    }
    if (isDigit(c) || (c === 0x2e && this.digitAt(start + 1))) {
      return this.number(start);
    }
    if (
      c === 0x3a &&
      text.charCodeAt(start + 1) === 0x3a &&
      this.free(start + 1)
    ) {
      return this.made('symbol', start, start + 2);
    }
    return this.made('symbol', start, start + 1);
  }

  private made(
    kind: TokenKind,
    start: number,
    end: number,
    value?: string,
  ): Token {
    this.pos = end;
    const token: Token = {
      kind,
      start,
      end,
      text: this.text.slice(start, end),
    };
    if (value !== undefined) token.value = value;
    return token;
  }

  private number(start: number): Token {
    let p = this.numberEnd(start);
    // SQL Server's `1.`.
    if (
      this.batch !== undefined &&
      this.text[p] === '.' &&
      !this.text.slice(start, p).includes('.')
    ) {
      p += 1;
    }
    if (!this.wordPartAt(p)) return this.made('number', start, p);
    while (this.wordPartAt(p)) p += 1;
    return this.made('word', start, p);
  }

  /**
   * The end of the number from `start` (appendix A.1). When mysql's end text
   * can start inside a number, every place the number would take is asked
   * first, so the number ends where the end text starts and is never read
   * past it (FR-02; FR-15: a number is read once, D-08).
   */
  private numberEnd(start: number): number {
    const text = this.text;
    let p = start;
    while (this.takes(p, isDigit(text.charCodeAt(p)))) p += 1;
    if (
      text.charCodeAt(p) === 0x2e &&
      this.takes(p, true) &&
      this.takes(p + 1, isDigit(text.charCodeAt(p + 1)))
    ) {
      p += 2;
      while (this.takes(p, isDigit(text.charCodeAt(p)))) p += 1;
    }
    const e = text.charCodeAt(p);
    if ((e === 0x45 || e === 0x65) && this.takes(p, true)) {
      let q = p + 1;
      const sign = text.charCodeAt(q);
      if ((sign === 0x2b || sign === 0x2d) && this.takes(q, true)) {
        q += 1;
      }
      if (this.takes(q, isDigit(text.charCodeAt(q)))) {
        q += 1;
        while (this.takes(q, isDigit(text.charCodeAt(q)))) q += 1;
        p = q;
      }
    }
    return p;
  }

  /** Whether a number takes `at`: `wanted` and no end text starts there. */
  private takes(at: number, wanted: boolean): boolean {
    this.numberLooked += 1;
    return wanted && (!this.inNumbers || !this.matcher.at(at));
  }

  /**
   * `'…'`, `"…"`, `` `…` `` or `[…]` from `quote`: the doubled quote is one,
   * in mysql strings `\` escapes (appendix A.1), and in SQL Server's a `\` and
   * the line break after it are left out (of a lone CR, the `\` only).
   */
  private quotedText(
    start: number,
    quote: number,
    mark: number,
    kind: 'string' | 'quoted',
  ): Token | undefined {
    const text = this.text;
    const length = text.length;
    const escapes = this.mysql && kind === 'string';
    const joins = this.batch !== undefined && kind === 'string';
    let value = '';
    let from = quote + 1;
    let p = from;
    while (p < length) {
      const c = text.charCodeAt(p);
      if (c === 0x5c && escapes) {
        if (p + 1 >= length) break;
        const next = text[p + 1]!;
        value += text.slice(from, p) + (MYSQL_ESCAPES[next] ?? next);
        p += 2;
        from = p;
      } else if (c === 0x5c && joins && /[\r\n]/.test(text[p + 1] ?? '')) {
        value += text.slice(from, p);
        p += 1;
        if (text.startsWith('\r\n', p)) p += 2;
        else if (text[p] === '\n') p += 1;
        from = p;
      } else if (c === mark) {
        value += text.slice(from, p);
        if (text.charCodeAt(p + 1) === mark) {
          value += text[p]!;
          p += 2;
          from = p;
        } else {
          return this.made(kind, start, p + 1, value);
        }
      } else {
        p += 1;
      }
    }
    return this.unclosed(
      kind === 'string' ? 'string' : 'quoted identifier',
      start,
    );
  }

  /** Oracle's `q'[…]'` from `start`, or `null` when there is none. */
  private alternativeQuote(start: number): Token | undefined | null {
    const text = this.text;
    let p = start;
    if (text[p] === 'n' || text[p] === 'N') p += 1;
    if (text[p] !== 'q' && text[p] !== 'Q') return null;
    if (text[p + 1] !== "'" || p + 2 >= text.length) return null;
    const open = String.fromCodePoint(text.codePointAt(p + 2)!);
    if (/\s/.test(open)) return null;
    const closer = { '[': ']', '{': '}', '<': '>', '(': ')' }[open] ?? open;
    const from = p + 2 + open.length;
    const close = text.indexOf(`${closer}'`, from);
    if (close < 0) return this.unclosed('string', start);
    return this.made(
      'string',
      start,
      close + closer.length + 1,
      text.slice(from, close),
    );
  }

  /** `$tag$ … $tag$` from `start`, or `null` when `$` opens none. */
  private dollarQuote(start: number): Token | undefined | null {
    const text = this.text;
    let p = start + 1;
    if (text.charCodeAt(p) !== 0x24) {
      if (!isWordStart(text.charCodeAt(p))) return null;
      while (p < text.length) {
        const c = text.charCodeAt(p);
        if (c === 0x24 || !isWordPart(c)) break;
        p += 1;
      }
      if (text.charCodeAt(p) !== 0x24) return null;
    }
    const tag = text.slice(start, p + 1);
    const close = text.indexOf(tag, p + 1);
    if (close < 0) return this.unclosed('dollar-quoted string', start);
    return this.made(
      'string',
      start,
      close + tag.length,
      text.slice(p + 1, close),
    );
  }

  /** `E'…'` from `start` (the `E`), with its value when it can be read. */
  private escapeLiteral(start: number): Token | undefined {
    const text = this.text;
    const length = text.length;
    let value = '';
    let readable = true;
    let p = start + 2;
    while (p < length) {
      const c = text.charCodeAt(p);
      if (c === 0x27) {
        if (text.charCodeAt(p + 1) === 0x27) {
          value += "'";
          p += 2;
          continue;
        }
        return this.made('string', start, p + 1, readable ? value : undefined);
      }
      if (c !== 0x5c) {
        value += text[p]!;
        p += 1;
        continue;
      }
      if (p + 1 >= length) break;
      const escape = this.escape(p + 1);
      if (escape.value === undefined) readable = false;
      else value += escape.value;
      p = escape.next;
    }
    return this.unclosed('string', start);
  }

  /**
   * The escape after a `\` at `at - 1` (appendix A.1): its value, or none
   * when the chosen row's condition fails, and where the literal goes on.
   */
  private escape(at: number): { value?: string; next: number } {
    const text = this.text;
    const c = text.charCodeAt(at);
    const plain = PG_ESCAPES[text[at]!];
    if (plain !== undefined) return { value: plain, next: at + 1 };
    if (isOctal(c)) {
      let p = at;
      let code = 0;
      while (p < at + 3 && isOctal(text.charCodeAt(p))) {
        code = code * 8 + text.charCodeAt(p) - 0x30;
        p += 1;
      }
      return { value: asciiOf(code), next: p };
    }
    if (c === 0x78) {
      let p = at + 1;
      let code = 0;
      while (p < at + 3 && hexValue(text.charCodeAt(p)) >= 0) {
        code = code * 16 + hexValue(text.charCodeAt(p));
        p += 1;
      }
      return { value: p === at + 1 ? undefined : asciiOf(code), next: p };
    }
    if (c === 0x75 || c === 0x55) {
      const digits = c === 0x75 ? 4 : 8;
      let p = at + 1;
      let code = 0;
      while (p < at + 1 + digits && hexValue(text.charCodeAt(p)) >= 0) {
        code = code * 16 + hexValue(text.charCodeAt(p));
        p += 1;
      }
      const whole = p === at + 1 + digits;
      const fits =
        whole &&
        code !== 0 &&
        !(code >= 0xd800 && code <= 0xdfff) &&
        code <= 0x10ffff;
      return { value: fits ? String.fromCodePoint(code) : undefined, next: p };
    }
    return { value: text[at]!, next: at + 1 };
  }
}

/** The character of an octal or hexadecimal escape: only 1 to 127. */
const asciiOf = (code: number): string | undefined =>
  code >= 1 && code <= 127 ? String.fromCharCode(code) : undefined;

/**
 * Where a mysql end text occurs in the text, found by one Knuth-Morris-Pratt
 * pass from `from` (FR-15: linear, whatever the length of the end text). The
 * lexer asks about places in order and never about a place before one it
 * asked already.
 */
class DelimiterMatcher {
  /** The longest proper prefix of the end text that is also a suffix, per prefix length. */
  private readonly failure: number[];
  /** The next text index to feed. */
  private scan: number;
  /** The length of the end text matched so far. */
  private matched = 0;
  /** Where the end text starts, from the last place asked on. */
  private readonly starts: number[] = [];
  private head = 0;

  constructor(
    private readonly text: string,
    private readonly pattern: string,
    from: number,
    /** The characters compared: counts on from the matcher before. */
    public steps = 0,
  ) {
    this.scan = from;
    const failure = [0];
    let k = 0;
    for (let i = 1; i < pattern.length; i += 1) {
      while (k > 0 && pattern[i] !== pattern[k]) k = failure[k - 1]!;
      if (pattern[i] === pattern[k]) k += 1;
      failure.push(k);
    }
    this.failure = failure;
  }

  /** Whether the end text starts at `at`. */
  at(at: number): boolean {
    this.feed(at + 1);
    return this.seek(at) === at;
  }

  /** Finds every start before `to`. */
  private feed(to: number): void {
    const { text, pattern, failure } = this;
    const need = Math.min(to - 1 + pattern.length, text.length);
    while (this.scan < need) {
      const c = text[this.scan];
      while (this.matched > 0 && pattern[this.matched] !== c) {
        this.matched = failure[this.matched - 1]!;
        this.steps += 1;
      }
      this.steps += 1;
      if (pattern[this.matched] === c) this.matched += 1;
      this.scan += 1;
      if (this.matched === pattern.length) {
        this.starts.push(this.scan - pattern.length);
        this.matched = failure[this.matched - 1]!;
      }
    }
  }

  /** The first start at or after `at` found so far; the ones before are dropped. */
  private seek(at: number): number | undefined {
    const starts = this.starts;
    while (this.head < starts.length && starts[this.head]! < at) this.head += 1;
    if (this.head > 1024 && this.head * 2 > starts.length) {
      starts.splice(0, this.head);
      this.head = 0;
    }
    return starts[this.head];
  }
}
