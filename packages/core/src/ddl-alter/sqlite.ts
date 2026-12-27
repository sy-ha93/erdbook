import { sqlite, sqliteWords } from '../ddl/dialects/sqlite.js';
import type { DdlColumn, DdlForeignKey, DdlTable } from '../ddl/types.js';
import type { AlterKey } from './pairs.js';
import type { AlterWords, Place } from './words.js';

/** `ALTER` for SQLite (`docs/specs/ddl-sqlite-alter.md`). */

const { quote, list, literal, defaultText, columnLine, bareType, counts } =
  sqliteWords;

const COMPUTED = /(?:^|\s)(?:generated\s+always\s+)?as\s*\(/i;
const isComputed = ({ type }: { type: string }): boolean => COMPUTED.test(type);

const typeKey = (type: string): string =>
  /['"`[]/.test(type)
    ? type.trim()
    : type
        .trim()
        .toLowerCase()
        .replace(/\s+/g, ' ')
        .replace(/ ?([(),]) ?/g, '$1');

/** What SQLite makes of a value on its way into a column. */
function affinity(type: string): 'integer' | 'text' | 'blob' | 'real' {
  const name = type.toLowerCase();
  if (name.includes('int')) return 'integer';
  if (/char|clob|text/.test(name)) return 'text';
  if (name.trim() === '' || name.includes('blob')) return 'blob';
  // Of NUMERIC and INTEGER the same is kept.
  return /real|floa|doub/.test(name) ? 'real' : 'integer';
}

const valuesOf: NonNullable<AlterWords['valuesOf']> = (before, after) => {
  if (isComputed({ type: after })) {
    return isComputed({ type: before }) ? 'computed-anew' : 'now-computed';
  }
  if (isComputed({ type: before })) return 'wider';
  const [from, to] = [affinity(before), affinity(after)];
  if (from === to || to === 'blob') return 'wider';
  if (from === 'integer' && to === 'text') {
    // A column of NUMERIC has numbers with a point too.
    return /int/i.test(before) ? 'wider' : 'values-cut';
  }
  return from === 'real' && to === 'integer' ? 'wider' : 'values-cut';
};

/** Whether SQLite numbers the rows by the column itself. */
const numbers = (table: DdlTable, { name, type }: DdlColumn): boolean =>
  table.primaryKey?.columns.length === 1 &&
  table.primaryKey.columns[0] === name &&
  typeKey(bareType(type)) === 'integer';

/** A table of both sides, once the names are the later ones. */
export interface SqliteChange {
  after: DdlTable;
  /** Its foreign keys in the later version. */
  links: readonly DdlForeignKey[];
  /** Those the earlier has not. */
  newLinks: readonly DdlForeignKey[];
  /** Whether one of the earlier goes. */
  unlinks: boolean;
  /** Whether a row may have no parent now. */
  checks: boolean;
  columns: readonly (readonly [DdlColumn, DdlColumn])[];
  /** Whether the type, default or NOT NULL of a column changes. */
  altered: boolean;
  added: readonly DdlColumn[];
  /** Earlier columns the later table has not, as they are named now. */
  kept: readonly DdlColumn[];
  dropKeys: readonly AlterKey[];
  addKeys: readonly AlterKey[];
}

/** The foreign key that can be written with a new column. */
const inlineLink = (
  { added, newLinks }: SqliteChange,
  name: string,
): DdlForeignKey | undefined =>
  newLinks.find(
    ({ columns }) =>
      columns.length === 1 &&
      columns[0] === name &&
      added.some((one) => one.name === name && one.default === undefined),
  );

/** Whether `ADD COLUMN` takes the column in a table with rows. */
const adds = ({ type, notNull, default: value }: DdlColumn): boolean =>
  !counts(type) &&
  !(isComputed({ type }) && (/\bstored\b/i.test(type) || notNull)) &&
  (value === undefined ? !notNull : value.kind !== 'expression');

/** Whether SQLite has no statement for the change: the table is made anew. */
export function isRemade(change: SqliteChange): boolean {
  const { altered, unlinks, added, newLinks, dropKeys, addKeys } = change;
  const inline = new Set(added.map(({ name }) => inlineLink(change, name)));
  return (
    altered ||
    unlinks ||
    [...dropKeys, ...addKeys].some(({ kind }) => kind !== 'index') ||
    !added.every(adds) ||
    // Which reads which is not known.
    added.filter(isComputed).length > 1 ||
    newLinks.some((key) => !inline.has(key))
  );
}

/** What a check says when it fails, by the column it is in. */
const SAYS = {
  ready:
    'the database is not that of the earlier version, or foreign keys are on',
  free: 'a name the draft gives is taken',
  named: 'a name was not changed',
  copied: 'the rows of a table were not copied',
  joined: 'a row has no parent',
  made: 'a table, column or index was not made',
};

type Names = readonly (readonly string[])[];

const lower = (name: string) => literal(sqlite.nameKey(name));
const rows = (names: Names): string =>
  `(VALUES ${names.map((row) => `(${row.map(lower).join(', ')})`).join(', ')})`;

/** Every column there is with its table. */
const COLUMNS =
  "main.sqlite_schema t JOIN pragma_table_xinfo(t.name) c WHERE t.type = 'table'";

/**
 * A program that goes on after an error (`sqlite3` reading a file) must lose
 * nothing. So nothing is rolled back on the way, where the statements after it
 * would run by themselves: each check that holds leaves a row in a temporary
 * table, and the last one, right before `COMMIT`, rolls all back when one is
 * missing.
 */
export class SqliteChecks {
  #count = 0;
  readonly #table: string;

  constructor(used: ReadonlySet<string>) {
    let name = 'erdbook_check';
    for (let n = 2; used.has(name); n += 1) name = `erdbook_check_${n}`;
    this.#table = `temp.${name}`;
  }

  /** Whether the statement is of the checks, not of the change. */
  owns(statement: string): boolean {
    return statement.includes(this.#table);
  }

  #check(kind: keyof typeof SAYS, test: string): string {
    this.#count += 1;
    return `INSERT INTO ${this.#table} (${kind}) SELECT ${test}`;
  }

  /**
   * @param known the tables made anew, each with every column of the earlier
   *   version: one that is there besides would go with its values.
   * @param taken names the draft gives, which nothing may have.
   */
  begin(known: Names, taken: readonly string[]): string[] {
    const tables = [...new Set(known.map(([table]) => table!))];
    const out = [
      `CREATE TABLE ${this.#table} (was_table, was_column, root, cid,\n  ${Object.entries(
        SAYS,
      )
        .map(([kind, says]) => `${kind} CONSTRAINT "${says}" CHECK (${kind})`)
        .join(
          ',\n  ',
        )},\n  done CONSTRAINT "something above failed, so all of it is undone" CHECK (done))`,
      this.#check(
        'ready',
        `(SELECT foreign_keys FROM pragma_foreign_keys) = 0${
          known.length === 0
            ? ''
            : ` AND (SELECT count(*) = ${known.length} AND sum((lower(t.name), lower(c.name)) IN ${rows(known)}) = ${known.length} FROM ${COLUMNS} AND lower(t.name) IN (${tables.map(lower).join(', ')}))`
        }`,
      ),
    ];
    if (taken.length > 0) {
      out.push(
        this.#check(
          'free',
          `count(*) = 0 FROM main.sqlite_schema WHERE lower(name) IN (${taken.map(lower).join(', ')})`,
        ),
      );
    }
    return out;
  }

  /** Before the names change: where each column is. */
  before(names: Names): string {
    const tables = [...new Set(names.map(([table]) => table!))];
    return `INSERT INTO ${this.#table} (was_table, was_column, root, cid) SELECT lower(t.name), lower(c.name), t.rootpage, c.cid FROM ${COLUMNS} AND lower(t.name) IN (${tables.map(lower).join(', ')})`;
  }

  /** `[earlier table, earlier column, table, column]`: the same columns have the new names. */
  named(names: Names): string {
    return this.#check(
      'named',
      `count(*) = ${names.length} FROM ${this.#table} w JOIN main.sqlite_schema t ON t.type = 'table' AND t.rootpage = w.root JOIN pragma_table_xinfo(t.name) c ON c.cid = w.cid WHERE (w.was_table, w.was_column, lower(t.name), lower(c.name)) IN ${rows(names)}`,
    );
  }

  copied(table: string, old: string): string {
    return this.#check(
      'copied',
      `(SELECT count(*) FROM main.${quote(table)}) = (SELECT count(*) FROM main.${quote(old)})`,
    );
  }

  joined(table: string): string {
    return this.#check(
      'joined',
      `NOT EXISTS (SELECT 1 FROM pragma_foreign_key_check(${literal(table)}))`,
    );
  }

  end(columns: Names, indexes: Names): string[] {
    const out: string[] = [];
    if (columns.length > 0) {
      out.push(
        this.#check(
          'made',
          `count(*) = ${columns.length} FROM ${COLUMNS} AND (lower(t.name), lower(c.name)) IN ${rows(columns)}`,
        ),
      );
    }
    if (indexes.length > 0) {
      out.push(
        this.#check(
          'made',
          `count(*) = ${indexes.length} FROM main.sqlite_schema WHERE type = 'index' AND (lower(tbl_name), lower(name)) IN ${rows(indexes)}`,
        ),
      );
    }
    const kinds = Object.keys(SAYS).join(', ');
    return [
      ...out,
      `INSERT OR ROLLBACK INTO ${this.#table} (done) SELECT count(coalesce(${kinds})) = ${this.#count} FROM ${this.#table}`,
      `DROP TABLE ${this.#table}`,
    ];
  }
}

/** Names for the earlier tables until their rows are copied. */
export function oldNames(
  changes: readonly SqliteChange[],
  /** Names of tables and indexes, as they are compared, that are not free. */
  used: ReadonlySet<string>,
): Map<SqliteChange, string> {
  const out = new Map<SqliteChange, string>();
  let n = 0;
  for (const change of changes.filter(isRemade)) {
    do n += 1;
    while (used.has(`erdbook_old_${n}`));
    out.set(change, `erdbook_old_${n}`);
  }
  return out;
}

/** The statements after those that give names, and before the `DROP`s. */
export function sqliteStatements(
  added: readonly (readonly [DdlTable, readonly DdlForeignKey[]])[],
  changes: readonly SqliteChange[],
  old: ReadonlyMap<SqliteChange, string>,
  checks: SqliteChecks,
): string[] {
  const out: string[] = [];
  if (old.size > 0) {
    // The foreign keys of other tables keep the name: it is of the new one soon.
    out.push('PRAGMA legacy_alter_table = ON');
    for (const [{ after }, name] of old) {
      out.push(`ALTER TABLE ${quote(after.name)} RENAME TO ${quote(name)}`);
    }
  }
  for (const [table, links] of added) {
    out.push(...sqlite.createTable(table, links));
  }
  for (const { after, links, kept, addKeys } of old.keys()) {
    out.push(
      ...sqlite.createTable(
        {
          ...after,
          columns: [
            ...after.columns,
            ...kept.map((column) => ({
              ...column,
              type: bareType(column.type),
            })),
          ],
          indexes: addKeys.filter(({ kind }) => kind === 'index'),
        },
        links,
      ),
    );
  }
  for (const change of changes) {
    if (old.has(change)) continue;
    const { after } = change;
    // A computed one may read another that is new.
    const plainFirst = [...change.added].sort(
      (x, y) => Number(isComputed(x)) - Number(isComputed(y)),
    );
    for (const column of plainFirst) {
      const link = inlineLink(change, column.name);
      out.push(
        `ALTER TABLE ${quote(after.name)} ADD COLUMN ${columnLine(column)}${link === undefined ? '' : ` ${sqliteWords.references(link)}`}${sqliteWords.comment(column.comment)}`,
      );
    }
    for (const index of change.addKeys) {
      out.push(sqliteWords.createIndex(after.name, index));
    }
  }
  if (old.size === 0) return out;

  for (const [change, name] of old) {
    const { after, columns, kept } = change;
    const names = [
      ...columns
        .filter(([, later]) => !isComputed(later))
        .map(([, one]) => one.name),
      ...kept.filter((one) => !isComputed(one)).map((one) => one.name),
    ];
    out.push(
      // `o.`: SQLite may take a quoted name that is no column for a text.
      `INSERT INTO ${quote(after.name)} (${list(names)})\n  SELECT ${names.map((one) => `o.${quote(one)}`).join(', ')} FROM ${quote(name)} AS o`,
      checks.copied(after.name, name),
    );
    if (columns.some(([x, y]) => counts(x.type) && counts(y.type))) {
      // It goes on from the highest number there was, not from the highest left.
      out.push(
        `DELETE FROM sqlite_sequence WHERE name = ${literal(after.name)}`,
        `INSERT INTO sqlite_sequence (name, seq) SELECT ${literal(after.name)}, seq FROM sqlite_sequence WHERE name = ${literal(name)}`,
      );
    }
  }
  for (const name of old.values()) out.push(`DROP TABLE ${quote(name)}`);
  for (const change of old.keys()) {
    if (change.checks) out.push(checks.joined(change.after.name));
  }
  out.push('PRAGMA legacy_alter_table = OFF');
  return out;
}

const never = (): never => {
  throw new Error('sqlite makes the table anew for it');
};

export const sqliteAlter: AlterWords = {
  remakes: true,
  numbers,
  keysFirst: true,
  mergesKeys: false,
  childIndex: false,
  // Two values may become the same: the keys are told again.
  holds: ({ type }) => type,
  everyKeyHolds: true,
  limit: () => undefined,
  keyNamesInSchema: (kind) => kind === 'index',
  linkNamesInSchema: false,
  frame: {
    begin: [
      '-- All of it or nothing: a check before COMMIT undoes all when something failed.',
      '-- Run it outside of a transaction of your own; with sqlite3, give -bail to stop at the first error.',
      'PRAGMA foreign_keys = OFF;',
      'PRAGMA legacy_alter_table = OFF;',
      'BEGIN;',
    ],
    end: ['COMMIT;', 'PRAGMA foreign_keys = ON;'],
  },
  namesPrimaryKey: true,
  renamesForeignKey: true,
  schemaOf: () => '',
  movesApart: false,
  keepsCounting: false,
  impliedSize: new Map(),
  nameKey: sqlite.nameKey,
  typeKey,
  defaultKey: (column) =>
    column.default === undefined ? '' : defaultText(column),
  isAuto: counts,
  bareType,
  valuesOf,
  bitsPadRight: false,
  action: (text) => text ?? 'NO ACTION',
  qualified: ({ name }) => quote(name),
  dropForeignKey: never,
  dropIndex: never,
  dropKeys: (_table, keys) =>
    keys
      .filter(({ kind }) => kind === 'index')
      .map(({ name }) => `DROP INDEX ${quote(name)}`),
  renameTable: (from, to) => {
    const rename = (x: string, y: string) =>
      `ALTER TABLE ${quote(x)} RENAME TO ${quote(y)}`;
    // One that differs in case only is taken, by itself.
    if (sqlite.nameKey(from.name) !== sqlite.nameKey(to.name)) {
      return [rename(from.name, to.name)];
    }
    const passing = `${to.name}_erdbook_tmp`;
    return [rename(from.name, passing), rename(passing, to.name)];
  },
  renameColumn: (table, from, to) =>
    `ALTER TABLE ${quote(table.name)} RENAME COLUMN ${quote(from)} TO ${quote(to)}`,
  renameKey: (table: Place, key, to) => [
    `DROP INDEX ${quote(key.name)}`,
    sqliteWords.createIndex(table.name, { ...key, name: to }),
  ],
  renameConstraint: never,
  dropColumn: (table, { name }) =>
    `ALTER TABLE ${quote(table.name)} DROP COLUMN ${quote(name)}`,
  commentKey: never,
  alterTable: () => [],
  implicitIndexes: () => new Map(),
};
