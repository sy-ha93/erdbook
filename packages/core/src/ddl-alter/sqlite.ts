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
  if (isComputed({ type: after })) return 'computed-anew';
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
    newLinks.some((key) => !inline.has(key))
  );
}

const CHECK = 'erdbook_check';

/**
 * The statements after those that give names. A program that goes on after an
 * error (`sqlite3` reading a file) must lose no row: the earlier tables take
 * names that only this transaction knows before anything can fail, every copy
 * rolls all of it back when it fails, and only those names are dropped.
 */
export function sqliteStatements(
  added: readonly (readonly [DdlTable, readonly DdlForeignKey[]])[],
  changes: readonly SqliteChange[],
  /** Names of tables and indexes, as they are compared, that are not free. */
  used: Set<string>,
): string[] {
  const out: string[] = [];
  const remade = changes.filter(isRemade).map((change) => {
    let n = 1;
    while (used.has(`erdbook_old_${n}`)) n += 1;
    used.add(`erdbook_old_${n}`);
    return { ...change, old: `erdbook_old_${n}` };
  });
  if (remade.length > 0) {
    // The foreign keys of other tables keep the name: it is of the new one soon.
    out.push('PRAGMA legacy_alter_table = ON');
    for (const { after, old } of remade) {
      out.push(`ALTER TABLE ${quote(after.name)} RENAME TO ${quote(old)}`);
    }
  }
  for (const [table, links] of added) {
    out.push(...sqlite.createTable(table, links));
  }
  for (const { after, links, kept, addKeys } of remade) {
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
    if (isRemade(change)) continue;
    const { after } = change;
    for (const column of change.added) {
      const link = inlineLink(change, column.name);
      out.push(
        `ALTER TABLE ${quote(after.name)} ADD COLUMN ${columnLine(column)}${link === undefined ? '' : ` ${sqliteWords.references(link)}`}${sqliteWords.comment(column.comment)}`,
      );
    }
    for (const index of change.addKeys) {
      out.push(sqliteWords.createIndex(after.name, index));
    }
  }
  if (remade.length === 0) return out;

  const numbered: string[] = [];
  for (const { after, columns, kept, old } of remade) {
    const names = [
      ...columns
        .filter(([, later]) => !isComputed(later))
        .map(([, { name }]) => name),
      ...kept.filter((column) => !isComputed(column)).map(({ name }) => name),
    ];
    out.push(
      `INSERT OR ROLLBACK INTO ${quote(after.name)} (${list(names)})\n  SELECT ${list(names)} FROM ${quote(old)}`,
    );
    if (columns.some(([x, y]) => counts(x.type) && counts(y.type))) {
      // It goes on from the highest number there was, not from the highest left.
      numbered.push(
        `DELETE FROM sqlite_sequence WHERE name = ${literal(after.name)}`,
        `INSERT INTO sqlite_sequence (name, seq) SELECT ${literal(after.name)}, seq FROM sqlite_sequence WHERE name = ${literal(old)}`,
      );
    }
  }
  out.push(...numbered);
  const check = (test: string) =>
    `INSERT OR ROLLBACK INTO temp.${CHECK} SELECT ${test}`;
  out.push(
    `CREATE TEMP TABLE ${CHECK} (ok CONSTRAINT "erdbook: a table was not copied, or a row has no parent" CHECK (ok))`,
    check(
      `count(*) = ${remade.length * 2} AND (SELECT foreign_keys FROM pragma_foreign_keys) = 0 FROM main.sqlite_schema WHERE type = 'table' AND name IN (${remade
        .flatMap(({ after, old }) => [after.name, old])
        .map(literal)
        .join(', ')})`,
    ),
    ...remade.map(({ after, old }) =>
      check(
        `(SELECT count(*) FROM ${quote(after.name)}) = (SELECT count(*) FROM ${quote(old)})`,
      ),
    ),
    ...remade
      .filter(({ checks }) => checks)
      .map(({ after }) =>
        check(
          `NOT EXISTS (SELECT 1 FROM pragma_foreign_key_check(${literal(after.name)}))`,
        ),
      ),
    `DROP TABLE temp.${CHECK}`,
    ...remade.map(({ old }) => `DROP TABLE ${quote(old)}`),
    'PRAGMA legacy_alter_table = OFF',
  );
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
      '-- All of it or nothing: run it outside of a transaction of your own.',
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
