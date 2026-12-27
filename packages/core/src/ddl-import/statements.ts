import { asciiLower } from '../ddl/dialects/raw-type.js';
import { Brackets, foldWord, isDefaultSchema } from './cursor.js';
import { Lexer, type Token } from './lexer.js';
import type { DdlImportDialect } from './types.js';

/** The statements the import reads (FR-03, appendix A.3). */
export type ReadKind =
  | 'create-table'
  | 'create-index'
  | 'alter-table'
  | 'alter-sequence'
  | 'comment-on'
  | 'extended-property'
  | 'drop-table'
  | 'use'
  | 'search-path';

/** A name as FR-03 folds it; without a schema when none was written. */
export interface QualifiedName {
  schema?: string;
  table: string;
}

/** A statement and its class (FR-03, appendix A.2). `at` is the offset of an issue. */
export type SplitStatement =
  | { type: 'read'; read: ReadKind; tokens: Token[] }
  | { type: 'ignored' }
  | {
      type: 'unsupported';
      label: string;
      at: number;
      /** The name of "가져오지 않은 이름" (decision 51). */
      remember?: QualifiedName;
    }
  | { type: 'unparsed'; reason: string; at: number };

/** `A`–`Z` only (D-06): the labels of appendix A.2 and FR-10. */
export const asciiUpper = (text: string): string =>
  text.replace(/[a-z]/g, (letter) =>
    String.fromCharCode(letter.charCodeAt(0) - 32),
  );

const SILENT_CREATE: ReadonlySet<string> = new Set([
  'schema',
  'database',
  'sequence',
  'extension',
  'role',
  'user',
  'tablespace',
  'collation',
  'publication',
  'subscription',
  'server',
  'language',
  'statistics',
  'operator',
  'cast',
  'conversion',
  'access',
  'text',
  'logfile',
]);

const SILENT_FIRST: ReadonlySet<string> = new Set([
  'set',
  'select',
  'begin',
  'start',
  'commit',
  'rollback',
  'savepoint',
  'release',
  'lock',
  'unlock',
  'grant',
  'revoke',
  'insert',
  'update',
  'delete',
  'replace',
  'truncate',
  'copy',
  'analyze',
  'vacuum',
  'reindex',
  'cluster',
  'refresh',
  'reset',
  'show',
  'call',
  'do',
  'flush',
  'security',
]);

/** First words of the silent actions of `ALTER TABLE` (appendix A.2; `SET` apart). */
const SILENT_ACTIONS: ReadonlySet<string> = new Set([
  'owner',
  'enable',
  'disable',
  'cluster',
  'replica',
  'force',
  'no',
  'validate',
  'reset',
  'auto_increment',
  'engine',
  'default',
  'convert',
  'row_format',
]);

/** And what SQL Server's scripts have besides. */
const SQLSERVER_FIRST: ReadonlySet<string> = new Set([
  'add',
  'backup',
  'close',
  'dbcc',
  'deallocate',
  'declare',
  'deny',
  'disable',
  'else',
  'enable',
  'end',
  'exec',
  'execute',
  'fetch',
  'if',
  'merge',
  'open',
  'print',
  'raiserror',
  'restore',
  'return',
  'save',
  'throw',
  'use',
  'waitfor',
  'while',
  'with',
]);

const SQLSERVER_CREATE: ReadonlySet<string> = new Set([
  'application',
  'assembly',
  'asymmetric',
  'certificate',
  'credential',
  'default',
  'event',
  'fulltext',
  'login',
  'master',
  'partition',
  'rule',
  'security',
  'symmetric',
]);

/** SQL Server: the actions that change nothing the model holds. The first word tells for the whole statement. */
const SQLSERVER_SILENT_ACTIONS: ReadonlySet<string> = new Set([
  'check',
  'nocheck',
  'enable',
  'disable',
  'rebuild',
  'set',
]);

/** What Oracle's scripts have besides. */
const ORACLE_FIRST: ReadonlySet<string> = new Set([
  'administer',
  'associate',
  'audit',
  'declare',
  'disassociate',
  'end',
  'explain',
  'flashback',
  'merge',
  'noaudit',
  'purge',
  'with',
]);

const ORACLE_CREATE: ReadonlySet<string> = new Set([
  'cluster',
  'context',
  'controlfile',
  'directory',
  'edition',
  'java',
  'library',
  'pfile',
  'pluggable',
  'profile',
  'public',
  'restore',
  'rollback',
  'spfile',
  'synonym',
]);

/** Oracle: the actions of `ALTER TABLE` on what the model does not hold. The first word tells for the whole statement. */
const ORACLE_SILENT_ACTIONS: ReadonlySet<string> = new Set([
  'allocate',
  'cache',
  'compress',
  'deallocate',
  'disable',
  'enable',
  'flashback',
  'initrans',
  'inmemory',
  'lob',
  'logging',
  'maxtrans',
  'minimize',
  'monitoring',
  'move',
  'no',
  'nocache',
  'nocompress',
  'nologging',
  'nomonitoring',
  'noparallel',
  'parallel',
  'pctfree',
  'pctused',
  'read',
  'result_cache',
  'row',
  'set',
  'shrink',
  'storage',
  'upgrade',
]);

/** Oracle's `SET UNUSED`, and `DISABLE` of a constraint: the table is not as the model has it. */
export const tellsOfTable = (first?: string, second?: string): boolean =>
  first === 'set'
    ? second === 'unused'
    : first === 'disable' &&
      ['constraint', 'primary', 'unique'].includes(second ?? '');

/** What SQLite's scripts have besides. */
const SQLITE_FIRST: ReadonlySet<string> = new Set([
  'attach',
  'detach',
  'end',
  'explain',
  'pragma',
  'values',
  'with',
]);

const UNKNOWN = 'not a statement the import reads';

/** The keyword of a word token (ASCII case folded), or `undefined`. */
const keyword = (token: Token | undefined): string | undefined =>
  token?.kind === 'word' ? asciiLower(token.text) : undefined;

const isName = (token: Token | undefined): token is Token =>
  token?.kind === 'word' || token?.kind === 'quoted';

const isSymbol = (token: Token | undefined, symbol: string): boolean =>
  token?.kind === 'symbol' && token.text === symbol;

/** `(` and `[` open, `)` and `]` close a bracket level (D-06). */
const isOpener = (token: Token | undefined): boolean =>
  isSymbol(token, '(') || isSymbol(token, '[');
const isCloser = (token: Token | undefined): boolean =>
  isSymbol(token, ')') || isSymbol(token, ']');

/**
 * The tokens of one statement as the classifier asks for them: kept only as
 * far as asked (`at`, `all`), and the rest read and dropped (`finish`).
 */
class StatementTokens {
  private readonly kept: Token[] = [];
  private done = false;
  /** A word `FROM` then a word `STDIN` at bracket level 0 (D-06), for `COPY`. */
  fromStdin = false;
  private previous: Token | undefined;
  private depth = 0;

  constructor(
    private readonly lexer: Lexer,
    private readonly work?: { kept: number },
  ) {}

  at(index: number): Token | undefined {
    while (this.kept.length <= index && this.pull(true));
    return this.kept[index];
  }

  all(): Token[] {
    while (this.pull(true));
    return this.kept;
  }

  finish(): void {
    while (this.pull(false));
  }

  private pull(keep: boolean): boolean {
    if (this.done) return false;
    const token = this.lexer.next();
    if (!token) {
      this.done = true;
      return false;
    }
    if (isOpener(token)) this.depth += 1;
    else if (isCloser(token)) this.depth -= 1;
    else if (
      this.depth === 0 &&
      keyword(this.previous) === 'from' &&
      keyword(token) === 'stdin'
    ) {
      this.fromStdin = true;
    }
    this.previous = token;
    if (keep) {
      this.kept.push(token);
      if (this.work) this.work.kept += 1;
    }
    return true;
  }
}

/**
 * The statements of `text` (without its byte order mark) one at a time,
 * classified by appendix A.2 (FR-02, FR-03). Statements with no token are
 * not statements; an unclosed thing makes the statement it ends in
 * `unparsed` and ends the text. `work.kept` counts the tokens kept
 * (FR-15, D-06 stage 8 review).
 */
export function* splitStatements(
  text: string,
  dialect: DdlImportDialect,
  work?: { kept: number },
): Generator<SplitStatement> {
  const lexer = new Lexer(text, dialect);
  for (;;) {
    const tokens = new StatementTokens(lexer, work);
    const first = tokens.at(0);
    let statement: SplitStatement | undefined;
    if (first) {
      statement = new Classifier(tokens, dialect).classify();
      if (statement.type === 'read') statement.tokens = tokens.all();
      tokens.finish();
    }
    const stop = lexer.stop;
    if (stop.kind === 'unterminated') {
      yield {
        type: 'unparsed',
        reason: `unterminated ${stop.what}`,
        at: stop.at,
      };
      return;
    }
    if (statement) yield statement;
    if (stop.kind === 'eof') return;
    if (
      dialect === 'postgresql' &&
      keyword(first) === 'copy' &&
      tokens.fromStdin
    ) {
      lexer.skipCopyData();
    }
  }
}

/** The rows of appendix A.2 for one statement. */
class Classifier {
  private readonly postgresql: boolean;
  private readonly sqlserver: boolean;
  private readonly oracle: boolean;
  private readonly sqlite: boolean;

  constructor(
    private readonly tokens: StatementTokens,
    private readonly dialect: DdlImportDialect,
  ) {
    this.postgresql = dialect === 'postgresql';
    this.sqlserver = dialect === 'sqlserver';
    this.oracle = dialect === 'oracle';
    this.sqlite = dialect === 'sqlite';
  }

  private word(index: number): string | undefined {
    return keyword(this.tokens.at(index));
  }

  classify(): SplitStatement {
    const first = this.tokens.at(0)!;
    if (first.kind === 'line') return { type: 'ignored' };
    if (this.sqlserver) {
      const called = this.procedure(first);
      if (called) return called;
    }
    switch (this.word(0)) {
      case 'create':
        return this.create(first);
      case 'alter':
        return this.alter();
      case 'drop':
        if (this.word(1) === 'table') return this.read('drop-table');
        if (this.word(1) === 'index') {
          return { type: 'unsupported', label: 'DROP INDEX', at: first.start };
        }
        return { type: 'ignored' };
      case 'comment':
        if ((this.postgresql || this.oracle) && this.word(1) === 'on') {
          const what = this.word(2);
          return what === 'table' ||
            what === 'column' ||
            (what === 'index' && this.postgresql)
            ? this.read('comment-on')
            : { type: 'ignored' };
        }
        break;
      case 'use':
        // SQL Server's is a database, not a schema.
        if (this.sqlserver) return { type: 'ignored' };
        if (!this.postgresql && !this.oracle) return this.read('use');
        break;
      case 'rename':
        if (this.oracle) {
          return { type: 'unsupported', label: 'RENAME', at: first.start };
        }
        break;
      case 'set':
        if (this.postgresql && this.word(1) === 'search_path') {
          return this.read('search-path');
        }
        return { type: 'ignored' };
    }
    const word = this.word(0) ?? '';
    if (
      SILENT_FIRST.has(word) ||
      (this.sqlserver && SQLSERVER_FIRST.has(word)) ||
      (this.oracle && ORACLE_FIRST.has(word)) ||
      (this.sqlite && SQLITE_FIRST.has(word))
    ) {
      return { type: 'ignored' };
    }
    return { type: 'unparsed', reason: UNKNOWN, at: first.start };
  }

  /** SQL Server: the call of a procedure that says something of a table (`EXEC` may be left out). */
  private procedure(first: Token): SplitStatement | undefined {
    let k = this.word(0) === 'exec' || this.word(0) === 'execute' ? 1 : 0;
    while (isName(this.tokens.at(k)) && isSymbol(this.tokens.at(k + 1), '.')) {
      k += isSymbol(this.tokens.at(k + 2), '.') ? 3 : 2;
    }
    const token = this.tokens.at(k);
    if (!isName(token)) return undefined;
    const name = asciiLower(token.value ?? token.text);
    if (name === 'sp_rename') {
      return { type: 'unsupported', label: 'sp_rename', at: first.start };
    }
    if (
      name !== 'sp_addextendedproperty' &&
      name !== 'sp_updateextendedproperty'
    ) {
      return undefined;
    }
    const all = this.tokens.all();
    const says = (what: string) =>
      all.some(
        ({ kind, value, text }) =>
          (kind === 'string' || isName({ kind } as Token)) &&
          asciiLower(value ?? text) === what,
      );
    return says('ms_description') && says('table')
      ? this.read('extended-property')
      : { type: 'ignored' };
  }

  /** `tokens` are filled in by `splitStatements`. */
  private read(read: ReadKind): SplitStatement {
    return { type: 'read', read, tokens: [] };
  }

  private create(first: Token): SplitStatement {
    let i = 1;
    if (
      this.word(1) === 'or' &&
      (this.word(2) === 'replace' ||
        (this.sqlserver && this.word(2) === 'alter'))
    ) {
      i = 3;
    }
    while (
      this.oracle &&
      ['editionable', 'noneditionable', 'force', 'noforce', 'no'].includes(
        this.word(i) ?? '',
      )
    ) {
      i += 1;
    }
    const unsupported = (
      label: string,
      remember?: QualifiedName,
    ): SplitStatement =>
      remember
        ? { type: 'unsupported', label, at: first.start, remember }
        : { type: 'unsupported', label, at: first.start };

    let j = i;
    const place = this.word(j);
    if (
      place === 'global' ||
      place === 'local' ||
      (place === 'private' && this.oracle)
    ) {
      j += 1;
    }
    if (this.word(j) === 'temporary' || this.word(j) === 'temp') {
      const next = this.tokens.at(j + 1);
      return unsupported(
        next?.kind === 'word'
          ? `CREATE TEMPORARY ${asciiUpper(next.text)}`
          : 'CREATE TEMPORARY',
      );
    }
    j = i;
    const kind = this.word(j);
    if (kind === 'global' || kind === 'local' || kind === 'unlogged') j += 1;
    if (this.word(j) === 'table') {
      if (this.sqlserver && this.tokens.at(j + 1)?.text.startsWith('#')) {
        return unsupported('CREATE TABLE of a temporary table');
      }
      return this.createTable(j + 1, unsupported);
    }

    j = i;
    if (this.word(j) === 'unique') j += 1;
    if (this.sqlserver) {
      if (this.word(j) === 'clustered' || this.word(j) === 'nonclustered') {
        j += 1;
      }
      // `COLUMNSTORE`, `SPATIAL`, `FULLTEXT`, `XML` and `PRIMARY XML`.
      const kind = this.word(j + 1) === 'xml' ? j + 1 : j;
      if (this.word(kind) !== 'index' && this.word(kind + 1) === 'index') {
        return unsupported(
          `CREATE ${asciiUpper(this.tokens.at(kind)!.text)} INDEX`,
        );
      }
    } else if (this.oracle) {
      if (this.word(j) === 'bitmap') j += 1;
    } else if (
      !this.postgresql &&
      (this.word(j) === 'fulltext' || this.word(j) === 'spatial')
    ) {
      j += 1;
    }
    if (this.word(j) === 'index') {
      // The server's own index of a LOB column.
      const made = this.oracle && this.qualifiedName(j + 1)?.name.table;
      return made && /^SYS_IL.*\$\$$/.test(made)
        ? { type: 'ignored' }
        : this.read('create-index');
    }

    const next = this.word(i);
    if (
      next !== undefined &&
      (SILENT_CREATE.has(next) ||
        (this.sqlserver && SQLSERVER_CREATE.has(next)) ||
        (this.oracle && ORACLE_CREATE.has(next)))
    ) {
      return { type: 'ignored' };
    }
    if (next === undefined) return unsupported('CREATE');
    const nextText = this.tokens.at(i)!.text;
    let label = `CREATE ${asciiUpper(nextText)}`;
    let name = i + 1;
    const after = this.tokens.at(i + 1);
    if (
      (next === 'materialized' ||
        next === 'foreign' ||
        next === 'recursive' ||
        (this.sqlite && next === 'virtual')) &&
      after?.kind === 'word'
    ) {
      label += ` ${asciiUpper(after.text)}`;
      name += 1;
    }
    if (
      (this.sqlserver && next === 'view') ||
      (this.oracle && (next === 'view' || next === 'materialized'))
    ) {
      return unsupported(label, this.qualifiedName(name)?.name);
    }
    if (!this.postgresql) return unsupported(label);
    const second = this.word(i + 1);
    let remembers = false;
    if (next === 'view' || next === 'type') {
      remembers = true;
    } else if (next === 'recursive' && second === 'view') {
      remembers = true;
    } else if (
      (next === 'materialized' && second === 'view') ||
      (next === 'foreign' && second === 'table')
    ) {
      remembers = true;
      name = this.skipIfNotExists(name);
    }
    const qualified = remembers ? this.qualifiedName(name) : undefined;
    return unsupported(label, qualified?.name);
  }

  private createTable(
    at: number,
    unsupported: (label: string, remember?: QualifiedName) => SplitStatement,
  ): SplitStatement {
    const qualified = this.qualifiedName(this.skipIfNotExists(at));
    if (!qualified) return this.read('create-table');
    const { name, next } = qualified;
    // SQLite's own tables, which `.schema` lists too.
    if (this.sqlite && /^sqlite_/i.test(name.table)) {
      return { type: 'ignored' };
    }
    const after = this.tokens.at(next);
    if (isSymbol(after, '(')) {
      const all = this.tokens.all();
      let brackets = new Brackets();
      let close = -1;
      for (let k = next; k < all.length; k += 1) {
        const step = brackets.step(all[k]);
        // D-06 (stage 2 review): a closer of the other kind; the grammar refuses it.
        if (step === 'mismatch') break;
        if (step === 'close' && brackets.depth === 0) {
          close = k;
          break;
        }
      }
      if (close >= 0) {
        brackets = new Brackets();
        for (let k = close + 1; k < all.length; k += 1) {
          const token = all[k];
          const step = brackets.step(token);
          // D-06: below level 0 or a closer of the other kind, there is no level 0 any more; the grammar refuses that closer.
          if (step === 'below' || step === 'mismatch') break;
          if (step === 'other' && brackets.depth === 0) {
            const word = keyword(token);
            // Oracle's `LOB (…) STORE AS` and `RETURN AS VALUE`.
            const stored =
              this.oracle &&
              ['store', 'return'].includes(keyword(all[k - 1]) ?? '');
            if (
              (word === 'as' && !stored) ||
              (!this.postgresql && word === 'select')
            ) {
              return unsupported('CREATE TABLE … AS', name);
            }
          }
        }
      }
      if (
        !this.postgresql &&
        !this.oracle &&
        !this.sqlite &&
        this.word(next + 1) === 'like'
      ) {
        return unsupported('CREATE TABLE … LIKE', name);
      }
      return this.read('create-table');
    }
    switch (keyword(after)) {
      case 'partition':
        return unsupported('CREATE TABLE … PARTITION OF', name);
      case 'like':
        return unsupported('CREATE TABLE … LIKE', name);
      case 'as':
        return unsupported('CREATE TABLE … AS', name);
      default:
        return unsupported('CREATE TABLE without a column list', name);
    }
  }

  private alter(): SplitStatement {
    const second = this.word(1);
    if (second === 'table') {
      return this.alterTableIsSilent()
        ? { type: 'ignored' }
        : this.read('alter-table');
    }
    if (second === 'sequence' && this.postgresql) {
      let at = 2;
      if (this.word(2) === 'if' && this.word(3) === 'exists') at = 4;
      const qualified = this.qualifiedName(at);
      if (
        qualified &&
        this.word(qualified.next) === 'owned' &&
        this.word(qualified.next + 1) === 'by'
      ) {
        return this.read('alter-sequence');
      }
    }
    if (
      second === 'session' &&
      this.oracle &&
      this.word(2) === 'set' &&
      this.word(3) === 'current_schema'
    ) {
      return this.read('use');
    }
    if (second === 'schema' && this.sqlserver) {
      // `ALTER SCHEMA s TRANSFER t` moves a table.
      return {
        type: 'unsupported',
        label: 'ALTER SCHEMA',
        at: this.tokens.at(0)!.start,
      };
    }
    return { type: 'ignored' };
  }

  /** `ALTER TABLE [IF EXISTS] [ONLY] <name> [*] <action>, …` whose actions are all silent. */
  private alterTableIsSilent(): boolean {
    const all = this.tokens.all();
    let at = 2;
    if (this.word(2) === 'if' && this.word(3) === 'exists') at = 4;
    if (this.word(at) === 'only') at += 1;
    const qualified = this.qualifiedName(at);
    if (!qualified) return false;
    at = qualified.next;
    if (isSymbol(all[at], '*')) at += 1;
    if (this.sqlserver) {
      // `WITH CHECK` and `WITH NOCHECK` before the action.
      if (this.word(at) === 'with') at += 2;
      return SQLSERVER_SILENT_ACTIONS.has(this.word(at) ?? '');
    }
    if (this.oracle) {
      return (
        ORACLE_SILENT_ACTIONS.has(this.word(at) ?? '') &&
        !tellsOfTable(this.word(at), this.word(at + 1))
      );
    }
    const brackets = new Brackets();
    let depth = 0;
    let start = at;
    for (let k = at; k <= all.length; k += 1) {
      const token = all[k];
      if (k === all.length || (depth === 0 && isSymbol(token, ','))) {
        if (!silentAction(all, start, k)) return false;
        start = k + 1;
        continue;
      }
      // D-06 (stage 2 review): a closer of the other kind is read, and the grammar refuses it.
      if (brackets.step(token) === 'mismatch') return false;
      if (isOpener(token)) depth += 1;
      else if (isCloser(token)) depth -= 1;
    }
    return true;
  }

  private skipIfNotExists(at: number): number {
    return this.word(at) === 'if' &&
      this.word(at + 1) === 'not' &&
      this.word(at + 2) === 'exists'
      ? at + 3
      : at;
  }

  /**
   * The qualified name at `at` (appendix A.3: one to three names joined by
   * `.`, the first of three dropped), folded by FR-03, and the index after
   * it. A fourth part or a `.` not followed by a name: no name (D-06).
   */
  private qualifiedName(
    at: number,
  ): { name: QualifiedName; next: number } | undefined {
    const parts: string[] = [];
    let k = at;
    for (;;) {
      const token = this.tokens.at(k);
      if (!isName(token)) return undefined;
      parts.push(this.fold(token));
      k += 1;
      if (!isSymbol(this.tokens.at(k), '.')) break;
      if (parts.length === 3) return undefined;
      k += 1;
    }
    const table = parts[parts.length - 1]!;
    const name: QualifiedName =
      parts.length === 1
        ? { table }
        : { schema: parts[parts.length - 2]!, table };
    if (isDefaultSchema(name.schema, this.dialect)) delete name.schema;
    return { name, next: k };
  }

  /** FR-03: postgresql and Oracle fold unquoted names; mysql keeps them. */
  private fold(token: Token): string {
    if (token.kind === 'quoted') return token.value!;
    return foldWord(token.text, this.dialect);
  }
}

/** Whether the action `all[start..end)` of `ALTER TABLE` is skipped silently (appendix A.2). */
function silentAction(
  all: readonly Token[],
  start: number,
  end: number,
): boolean {
  if (start >= end) return true;
  const word = (k: number) => (k < end ? keyword(all[k]) : undefined);
  const first = word(start);
  if (first === undefined) return false;
  if (SILENT_ACTIONS.has(first)) return true;
  if (first === 'set') return word(start + 1) !== 'schema';
  if (first !== 'alter') return false;
  let k = start + 1;
  if (word(k) === 'column') k += 1;
  if (k >= end || !isName(all[k])) return false;
  k += 1;
  const action = word(k);
  const next = k + 1 < end ? all[k + 1] : undefined;
  if (action === 'set') {
    const what = keyword(next);
    return (
      what === 'statistics' ||
      what === 'storage' ||
      what === 'compression' ||
      isSymbol(next, '(')
    );
  }
  return action === 'reset' && isSymbol(next, '(');
}
