import { asciiLower } from '../ddl/dialects/raw-type.js';
import type { Token } from './lexer.js';

/** Words that are reserved in T-SQL and begin a statement: outside brackets, a new one starts at them. */
const STARTS: ReadonlySet<string> = new Set([
  'alter',
  'begin',
  'commit',
  'create',
  'dbcc',
  'declare',
  'delete',
  'deny',
  'drop',
  'else',
  'end',
  'exec',
  'execute',
  'grant',
  'if',
  'insert',
  'merge',
  'print',
  'raiserror',
  'return',
  'revoke',
  'rollback',
  'select',
  'set',
  'truncate',
  'update',
  'use',
  'while',
]);

/** Statements that hold other statements' words: only what they never hold ends them. */
const HOLDS: Readonly<Record<string, ReadonlySet<string>>> = {
  declare: new Set(['select']),
  insert: new Set(['select', 'exec', 'execute']),
  merge: new Set(['select', 'insert', 'update', 'delete', 'set']),
  select: new Set(['select']),
  update: new Set(['select', 'set']),
  with: new Set(['select', 'insert', 'update', 'delete', 'set', 'merge']),
};

/** What `CREATE` and `ALTER` make that is a batch of its own, with statements inside. */
const MODULES: ReadonlySet<string> = new Set([
  'function',
  'proc',
  'procedure',
  'trigger',
  'view',
]);

/** After `ALTER` or `DROP`: a statement of its own, not an action of `ALTER TABLE`. */
const OBJECT =
  /\s*(?:table|index|view|proc|procedure|function|trigger|schema|database|sequence|type|role|user|login|synonym|statistics|default|rule|partition|fulltext|assembly|xml|security|server|authorization)\b/iy;
const INDEX = /\s*index\b/iy;
const EXISTS = /\s*exists\b/iy;
const OPENS = /\s*\(/y;
const SEPARATOR =
  /go[ \t]*(?:\d+[ \t]*)?(?:;[ \t]*)?(?:--[^\n]*)?\r?(?=\n|$)/iy;

/**
 * Where statements of a SQL Server script end: at `GO` on a line of its own,
 * and, as `;` may be left out, before a word that only starts one. A
 * procedure, function, trigger or view takes the rest of its batch.
 */
export class BatchReader {
  /** The first words of the statement, for what kind it is. */
  private lead: string[] = [];
  private previous = '';
  private depth = 0;
  private cases = 0;
  /** Where the name after `ALTER TABLE` is: its tokens so far are it alone. */
  private naming: 'name' | 'dot' | 'over' = 'dot';
  /** `GRANT`, `DENY` or `REVOKE` before its `TO` or `FROM`: names of statements follow. */
  private granting = false;
  /** Only `GO` ends this statement. */
  wholeBatch = false;

  constructor(private readonly text: string) {}

  reset(): void {
    this.lead = [];
    this.previous = '';
    this.depth = 0;
    this.cases = 0;
    this.naming = 'dot';
    this.granting = false;
    this.wholeBatch = false;
  }

  /** The end of the `GO` line `token` is, if it is one. */
  separatorEnd(token: Token): number | undefined {
    if (token.kind !== 'word' || asciiLower(token.text) !== 'go') return;
    let at = token.start - 1;
    while (this.text[at] === ' ' || this.text[at] === '\t') at -= 1;
    if (at >= 0 && this.text[at] !== '\n') return;
    SEPARATOR.lastIndex = token.start;
    return SEPARATOR.test(this.text) ? SEPARATOR.lastIndex : undefined;
  }

  /** Whether `token`, not the first of its statement, starts the next one. */
  starts(token: Token): boolean {
    if (token.kind !== 'word' || this.wholeBatch) return false;
    if (this.depth > 0 || this.granting) return false;
    const word = asciiLower(token.text);
    if (!STARTS.has(word)) return false;
    const [first = '', second = ''] = this.lead;
    if (Object.hasOwn(HOLDS, first) && HOLDS[first]!.has(word)) return false;
    const next = (pattern: RegExp) => {
      pattern.lastIndex = token.end;
      return pattern.test(this.text);
    };
    switch (word) {
      case 'delete':
      case 'update':
        return this.previous !== 'on';
      case 'set':
        if (this.previous === 'delete' || this.previous === 'update')
          return false;
        if (first !== 'alter') return true;
        return !(second === 'database' || next(OPENS));
      case 'alter':
      case 'drop':
        // `CREATE OR ALTER`, and the actions of `ALTER TABLE`.
        if (this.previous === 'or') return false;
        if (first !== 'alter' || second !== 'table') return true;
        // `ALTER TABLE t DROP INDEX i` of a memory-optimized table.
        if (this.naming === 'name' && next(INDEX)) return false;
        return next(OBJECT);
      case 'grant':
        // `WITH GRANT OPTION`.
        return this.previous !== 'with';
      case 'if':
        return !((first === 'drop' || first === 'alter') && next(EXISTS));
      case 'else':
      case 'end':
        return this.cases === 0;
      default:
        return true;
    }
  }

  take(token: Token): void {
    if (token.kind === 'symbol') {
      if (token.text === '(') this.depth += 1;
      else if (token.text === ')') this.depth = Math.max(this.depth - 1, 0);
    }
    const word = token.kind === 'word' ? asciiLower(token.text) : '';
    this.previous = word;
    if (this.depth === 0) {
      if (word === 'case') this.cases += 1;
      else if (word === 'end' && this.cases > 0) this.cases -= 1;
    }
    if (this.lead.length >= 2 && this.naming !== 'over') {
      if (token.kind === 'symbol' && token.text === '.') this.naming = 'dot';
      else this.naming = this.naming === 'dot' ? 'name' : 'over';
    }
    if (this.granting && (word === 'to' || word === 'from')) {
      this.granting = false;
    }
    if (this.lead.length >= 4) return;
    this.lead.push(word);
    if (this.lead.length === 1) {
      this.granting = word === 'grant' || word === 'deny' || word === 'revoke';
    }
    const [first, second, third, fourth] = this.lead;
    if (first === 'create' || first === 'alter') {
      const what = second === 'or' && third === 'alter' ? fourth : second;
      if (what !== undefined && MODULES.has(what)) this.wholeBatch = true;
    }
  }
}
