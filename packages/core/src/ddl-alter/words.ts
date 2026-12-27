import { mysql, mysqlWords } from '../ddl/dialects/mysql.js';
import { postgresql, postgresqlWords } from '../ddl/dialects/postgresql.js';
import type { DdlColumn, DdlForeignKey, DdlTable } from '../ddl/types.js';
import type { AlterWarningCode, DdlAlterDialect } from './types.js';
import { oracleAlter } from './oracle.js';
import { sqliteAlter } from './sqlite.js';
import { sqlserverAlter } from './sqlserver.js';
import {
  type AlterKey,
  type AlterSide,
  keysOf,
  placeKey,
  required,
} from './pairs.js';

export type Place = { schema?: string; name: string };

/** A column of both sides and what of it differs, NOT NULL with the primary key's. */
export interface ColumnChange {
  before: DdlColumn;
  after: DdlColumn;
  type: boolean;
  default: boolean;
  notNull: boolean;
  comment: boolean;
  /** What a key on the column does not stand: it is dropped, and made again. */
  holds: boolean;
  /** Why the DBMS does not make the whole change, and whether nothing of the type is done. */
  limit?: AlterLimit;
}

export interface AlterLimit {
  reason: string;
  whole: boolean;
}

export interface TableChange {
  before: DdlTable;
  after: DdlTable;
  /** Earlier columns the later table has not, still there. */
  kept: readonly DdlColumn[];
  dropKeys: readonly AlterKey[];
  changes: readonly ColumnChange[];
  added: readonly DdlColumn[];
  addKeys: readonly AlterKey[];
  /** Keys that stay, under their later names. */
  keptKeys: readonly AlterKey[];
}

/** What `ALTER` needs of a DBMS. Statements come without the ending `;`. */
export interface AlterWords {
  /** Most changes make the table anew (`sqliteStatements`). */
  remakes?: true;
  /** Whether the DBMS numbers the rows by the column, whatever its type says. */
  numbers?(table: DdlTable, column: DdlColumn): boolean;
  /** Keys are dropped before any name changes, on their own. */
  keysFirst: boolean;
  /** `CREATE TABLE` makes one key of two over the same columns. */
  mergesKeys: boolean;
  /** A foreign key stands on an index of the child too. */
  childIndex: boolean;
  /** Whether a key on the column does not stand its change. */
  holds(
    change: Pick<ColumnChange, 'before' | 'after' | 'type' | 'notNull'>,
  ): boolean;
  /** Not only foreign keys: any key on such a column goes and comes back. */
  everyKeyHolds: boolean;
  /** What of the change the DBMS cannot make. */
  limit(before: DdlColumn, after: DdlColumn): AlterLimit | undefined;
  /** Whether a column left as it is can be in a new key of the kind. */
  keyable?(column: DdlColumn, kind: AlterKey['kind']): boolean;
  /** The types of the two sides of a foreign key must share this; where it matters. */
  linkType?(type: string): string;
  /** NOT NULL by itself where dropping the primary key takes away what it gave. */
  ownNotNull?(column: DdlColumn): boolean;
  /** Whether the names of these keys are one group in a schema, with the tables', not in a table. */
  keyNamesInSchema(kind: AlterKey['kind']): boolean;
  /** The names of foreign keys are in that group too. */
  linkNamesInSchema: boolean;
  /** The lines around the statements. */
  frame: { begin: readonly string[]; end: readonly string[] };
  namesPrimaryKey: boolean;
  renamesForeignKey: boolean;
  /** A schema as it is compared. */
  schemaOf(schema: string | undefined): string;
  /** A table moves to another schema and to another name in two statements. */
  movesApart: boolean;
  /** No table moves to another schema. */
  staysInSchema?: true;
  /** A table counts in one column; `stops`: one there can stop. */
  countsOnce?: { counts(type: string): boolean; stops: boolean };
  /** Whether what counts already may be stopped by its new options. */
  countingAtRisk?(from: string, to: string): boolean;
  /** A type a table has one column of. */
  oneInTable?(type: string): boolean;
  /** Whether the values come from the row's other columns: one can be NULL. */
  computes?(type: string): boolean;
  /** A default that gives no value. */
  emptyDefault?(column: DdlColumn): boolean;
  /** A removed column goes on counting until its `DROP` runs. */
  keepsCounting: boolean;
  /** Length and scale of a type that says none, where the DBMS has some. */
  impliedSize: ReadonlyMap<string, readonly [number, number]>;
  nameKey(name: string): string;
  typeKey(type: string): string;
  defaultKey(column: DdlColumn): string;
  isAuto(type: string): boolean;
  /** The type without what counts. */
  bareType(type: string): string;
  /** What a change of type does to the values, where the common rules do not say it. */
  valuesOf?(from: string, to: string): AlterWarningCode | 'wider' | undefined;
  /** Whether a `bit(n)` made longer gets its zeros on the right, which changes the value. */
  bitsPadRight: boolean;
  action(text: string | undefined): string;
  qualified(place: Place): string;
  dropForeignKey(table: Place, name: string): string;
  dropIndex(table: Place, name: string): string;
  dropKeys(table: DdlTable, keys: readonly AlterKey[]): string[];
  renameTable(from: Place, to: Place): string[];
  renameColumn(table: Place, from: string, to: string): string;
  renameKey(table: Place, key: AlterKey, to: string): string[];
  renameConstraint(table: Place, from: string, to: string): string;
  dropColumn(table: Place, column: DdlColumn): string;
  /** The comment of a key that stays; `apart`: it costs making the index anew. */
  commentKey(
    table: Place,
    key: AlterKey,
    earlier: AlterKey,
  ): { text: string; apart?: true };
  /** Columns, keys and comments of a table both sides have, under the later names. */
  alterTable(change: TableChange): string[];
  /** The foreign keys that made an index of their own (`owner` is itself) or stand on one. */
  implicitIndexes(
    side: AlterSide,
  ): Map<DdlForeignKey, { owner: DdlForeignKey }>;
}

/** A type for comparing: case and white space say nothing outside quotes. */
const typeKey = (type: string): string =>
  /['"`]/.test(type)
    ? type.trim()
    : type
        .trim()
        .toLowerCase()
        .replace(/\s+/g, ' ')
        .replace(/ ?([(),]) ?/g, '$1');

const statement = (table: string, parts: readonly string[]): string[] =>
  parts.length === 0 ? [] : [`ALTER TABLE ${table}\n  ${parts.join(',\n  ')}`];

const pg = postgresqlWords;

/** `GENERATED … AS IDENTITY` of a type text. */
/** The length of a `bit(n)`; `undefined` for a `bit varying`. */
const fixedBits = (type: string): number | undefined => {
  const found = /^bit\s*(?:\(\s*(\d+)\s*\))?\s*$/i.exec(type.trim());
  return found ? Number(found[1] ?? 1) : undefined;
};

/**
 * Whether a cast written out would cut a longer value without an error. The
 * change without one does the same conversion and fails instead.
 */
const cutsSilently = (from: string, to: string): boolean => {
  const listed = (type: string) => /\]\s*$/.test(type);
  // Only a cast written out makes a list of a text.
  if (listed(to) && !listed(from)) return false;
  // `char` with no length has one of 1.
  const text = to.trim().replace(/^national\s+/i, '');
  if (
    /^(?:varchar|bpchar|n?char(?:acter)?(?:\s+varying)?)\s*\(/i.test(text) ||
    /^(?:n?char|character)\s*(?:\[\s*\]\s*)*$/i.test(text)
  ) {
    return true;
  }
  if (!/^(?:bit|varbit)\b/i.test(from) || !/^(?:bit|varbit)\b/i.test(to)) {
    return false;
  }
  // Every value of a `bit(n)` is as long as it: only the cast makes one longer.
  const [was, now] = [fixedBits(from), fixedBits(to)];
  return was === undefined || now === undefined || now < was;
};

const IDENTITY =
  /\s+(generated\s+(?:always|by\s+default)\s+as\s+identity.*)$/is;
const pgBase = (type: string): string => {
  const bare = type.trim().replace(IDENTITY, '');
  return pg.serials.get(bare.toLowerCase()) ?? bare;
};
const identityOf = (type: string) => {
  const clause = IDENTITY.exec(type)?.[1];
  const parts =
    clause === undefined
      ? null
      : /^generated\s+(always|by\s+default)\s+as\s+identity\s*(.*)$/is.exec(
          clause,
        );
  return parts === null
    ? undefined
    : { mode: typeKey(parts[1]!), options: typeKey(parts[2]!) };
};
const isPgAuto = (type: string): boolean =>
  IDENTITY.test(type) || pg.serials.has(type.trim().toLowerCase());

const pgDropKey = (key: AlterKey, table: Place): string =>
  key.kind === 'index'
    ? `DROP INDEX ${pg.qualified({ ...place(table), name: key.name })}`
    : `ALTER TABLE ${pg.qualified(table)} DROP CONSTRAINT ${pg.quote(key.name)}`;

const place = ({ schema, name }: Place): Place =>
  schema === undefined ? { name } : { schema, name };

/** The schema a name without one is taken to be in: the DDL's `public`. */
const schemaOfPg = (schema: string | undefined): string =>
  schema === 'public' ? '' : (schema ?? '');

const postgresqlAlter: AlterWords = {
  keysFirst: true,
  mergesKeys: true,
  childIndex: false,
  holds: ({ type }) => type,
  everyKeyHolds: false,
  limit: () => undefined,
  keyNamesInSchema: () => true,
  linkNamesInSchema: false,
  frame: { begin: ['BEGIN;'], end: ['COMMIT;'] },
  namesPrimaryKey: true,
  renamesForeignKey: true,
  schemaOf: schemaOfPg,
  movesApart: true,
  keepsCounting: true,
  impliedSize: new Map([
    ['char', [1, 0]],
    ['character', [1, 0]],
    ['bit', [1, 0]],
  ]),
  nameKey: postgresql.nameKey,
  typeKey,
  defaultKey: (column) =>
    column.default === undefined ? '' : pg.defaultText(column.default),
  isAuto: isPgAuto,
  bareType: pgBase,
  bitsPadRight: true,
  action: (text) => text ?? 'NO ACTION',
  qualified: pg.qualified,
  dropForeignKey: (table, name) =>
    `ALTER TABLE ${pg.qualified(table)} DROP CONSTRAINT ${pg.quote(name)}`,
  dropIndex: (table, name) =>
    `DROP INDEX ${pg.qualified({ ...place(table), name })}`,
  dropKeys: (table, keys) => keys.map((key) => pgDropKey(key, table)),
  // One of the two at a time (`movesApart`).
  renameTable: (from, to) => [
    schemaOfPg(from.schema) === schemaOfPg(to.schema)
      ? `ALTER TABLE ${pg.qualified(from)} RENAME TO ${pg.quote(to.name)}`
      : `ALTER TABLE ${pg.qualified(from)} SET SCHEMA ${pg.quote(to.schema ?? 'public')}`,
  ],
  renameColumn: (table, from, to) =>
    `ALTER TABLE ${pg.qualified(table)} RENAME COLUMN ${pg.quote(from)} TO ${pg.quote(to)}`,
  renameKey: (table, key, to) => [
    key.kind === 'index'
      ? `ALTER INDEX ${pg.qualified({ ...place(table), name: key.name })} RENAME TO ${pg.quote(to)}`
      : `ALTER TABLE ${pg.qualified(table)} RENAME CONSTRAINT ${pg.quote(key.name)} TO ${pg.quote(to)}`,
  ],
  renameConstraint: (table, from, to) =>
    `ALTER TABLE ${pg.qualified(table)} RENAME CONSTRAINT ${pg.quote(from)} TO ${pg.quote(to)}`,
  dropColumn: (table, { name }) =>
    `ALTER TABLE ${pg.qualified(table)} DROP COLUMN ${pg.quote(name)}`,
  commentKey: (table, key) => ({
    text: pg.keyComment(table, key.name, key.comment ?? ''),
  }),
  alterTable({ before, after, changes, added, addKeys }) {
    const table = pg.qualified(after);
    const parts: string[] = [];
    const counting: DdlColumn[] = [];
    const identities: DdlColumn[] = [];
    /** `serial` to `bigserial`: its sequence goes on, with the new range. */
    const widened: ColumnChange[] = [];
    for (const change of changes) {
      const { before: x, after: y } = change;
      const column = `ALTER COLUMN ${pg.quote(y.name)}`;
      const auto = [isPgAuto(x.type), isPgAuto(y.type)] as const;
      const from = pgBase(x.type);
      const to = pgBase(y.type);
      const retyped = typeKey(from) !== typeKey(to);
      const was = identityOf(x.type);
      const now = identityOf(y.type);
      // The same sequence goes on: another mode or type does not start it anew.
      const stays =
        was !== undefined && now !== undefined && was.options === now.options;
      const serials = auto[0] && auto[1] && !was && !now;
      if (change.type && auto[0] && !stays && !serials) {
        const clause = IDENTITY.exec(x.type)?.[1];
        parts.push(
          clause === undefined
            ? `${column} DROP DEFAULT`
            : `${column} DROP IDENTITY`,
        );
      }
      // An earlier default may not convert to the new type.
      const aside =
        x.default !== undefined && (retyped || y.default === undefined);
      if (aside) parts.push(`${column} DROP DEFAULT`);
      if (retyped) {
        parts.push(
          cutsSilently(from, to)
            ? `${column} TYPE ${to}`
            : `${column} TYPE ${to} USING ${pg.quote(y.name)}::${to}`,
        );
      }
      if (y.default !== undefined && (aside || change.default)) {
        parts.push(`${column} SET DEFAULT ${pg.defaultText(y.default)}`);
      }
      const clause = IDENTITY.exec(y.type)?.[1];
      if (change.notNull) {
        parts.push(`${column} ${required(after, y) ? 'SET' : 'DROP'} NOT NULL`);
      }
      if (stays) {
        if (was.mode !== now.mode) {
          parts.push(`${column} SET GENERATED ${now.mode.toUpperCase()}`);
        }
      } else if (change.type && clause !== undefined) {
        parts.push(`${column} ADD ${clause}`);
        identities.push(y);
      } else if (change.type && serials) {
        widened.push(change);
      } else if (change.type && auto[1]) {
        counting.push(y);
      }
    }
    for (const column of added) {
      parts.push(`ADD COLUMN ${pg.columnLine(column)}`);
    }
    for (const key of addKeys) {
      if (key.kind === 'index') continue;
      parts.push(
        `ADD CONSTRAINT ${pg.quote(key.name)} ${key.kind === 'primary' ? 'PRIMARY KEY' : 'UNIQUE'} (${pg.list(key.columns)})`,
      );
    }
    const out = parts.map((part) => `ALTER TABLE ${table} ${part}`);
    for (const key of addKeys) {
      if (key.kind !== 'index') continue;
      out.push(
        `CREATE INDEX ${pg.quote(key.name)} ON ${table} (${pg.list(key.columns)})`,
      );
    }
    for (const { after: y } of widened) {
      // The database knows its name: the earlier DDL's own may have been taken.
      out.push(
        `DO $erdbook$ BEGIN EXECUTE 'ALTER SEQUENCE ' || pg_get_serial_sequence(${pg.literal(table)}, ${pg.literal(y.name)}) || ' AS ${pgBase(y.type)}'; END $erdbook$`,
      );
    }
    for (const { name, type } of identities) {
      const options = identityOf(type)?.options ?? '';
      if (/\bincrement (?:by )?-/.test(options)) continue;
      const start = /\bstart (?:with )?(\d+)/.exec(options)?.[1] ?? '1';
      // Going on from the values there. An earlier `serial` may own another
      // sequence, so the identity's own is asked for.
      out.push(
        `SELECT setval(d.objid::regclass, m.last) FROM (SELECT max(${pg.quote(name)}) AS last FROM ${table}) m, pg_depend d JOIN pg_attribute a ON a.attrelid = d.refobjid AND a.attnum = d.refobjsubid WHERE d.refobjid = ${pg.literal(table)}::regclass AND d.classid = 'pg_class'::regclass AND a.attname = ${pg.literal(name)} AND d.deptype = 'i' AND m.last >= ${start}`,
      );
    }
    for (const { name } of counting) {
      // What `serial` stands for, going on from the values there.
      const sequence = pg.qualified({
        ...place(after),
        name: `${after.name}_${name}_seq`,
      });
      const next = `nextval(${pg.literal(sequence)})`;
      const column = pg.quote(name);
      out.push(
        `CREATE SEQUENCE ${sequence} OWNED BY ${table}.${column}`,
        `ALTER TABLE ${table} ALTER COLUMN ${column} SET DEFAULT ${next}`,
        `SELECT setval(${pg.literal(sequence)}, coalesce(max(${column}), 0) + 1, false) FROM ${table}`,
      );
    }
    const comment = (what: string, text: string) =>
      out.push(
        `COMMENT ON ${what} IS ${text === '' ? 'NULL' : pg.literal(text)}`,
      );
    if (before.comment !== after.comment) {
      comment(`TABLE ${table}`, after.comment);
    }
    for (const column of [
      ...changes.filter((one) => one.comment).map((one) => one.after),
      ...added.filter((one) => one.comment !== ''),
    ]) {
      comment(`COLUMN ${table}.${pg.quote(column.name)}`, column.comment);
    }
    for (const key of addKeys) {
      if (key.comment === undefined) continue;
      out.push(pg.keyComment(after, key.name, key.comment));
    }
    return out;
  },
  implicitIndexes: () => new Map(),
};

const my = mysqlWords;
const AUTO = /\bauto_increment\b|^\s*serial\s*$/i;

const myDropKey = (key: AlterKey): string =>
  key.kind === 'primary'
    ? 'DROP PRIMARY KEY'
    : `DROP INDEX ${my.quote(key.name)}`;

const myAddKey = (key: AlterKey): string => {
  const rest = `(${my.list(key.columns)})${my.keyComment(key)}`;
  if (key.kind === 'primary') return `ADD PRIMARY KEY ${rest}`;
  return key.kind === 'unique'
    ? `ADD CONSTRAINT ${my.quote(key.name)} UNIQUE ${rest}`
    : `ADD INDEX ${my.quote(key.name)} ${rest}`;
};

const mysqlAlter: AlterWords = {
  keysFirst: false,
  mergesKeys: false,
  childIndex: true,
  holds: ({ type, notNull }) => type || notNull,
  everyKeyHolds: false,
  limit: () => undefined,
  keyNamesInSchema: () => false,
  linkNamesInSchema: false,
  frame: {
    begin: [
      '-- MySQL commits each statement; one that fails leaves the ones before it done.',
    ],
    end: [],
  },
  namesPrimaryKey: false,
  renamesForeignKey: false,
  schemaOf: (schema) => schema ?? '',
  movesApart: false,
  keepsCounting: false,
  impliedSize: new Map([
    ['decimal', [10, 0]],
    ['numeric', [10, 0]],
    ['dec', [10, 0]],
    ['fixed', [10, 0]],
    ['datetime', [0, 0]],
    ['timestamp', [0, 0]],
    ['time', [0, 0]],
    ['char', [1, 0]],
    ['binary', [1, 0]],
    ['bit', [1, 0]],
  ]),
  nameKey: mysql.nameKey,
  typeKey,
  defaultKey: (column) =>
    column.default === undefined ? '' : my.defaultText(column),
  isAuto: (type) => AUTO.test(type),
  bareType: (type) => mysql.foreignKeyType(type).text,
  bitsPadRight: false,
  action: (text) =>
    text === undefined || text === 'RESTRICT' ? 'NO ACTION' : text,
  qualified: my.qualified,
  dropForeignKey: (table, name) =>
    `ALTER TABLE ${my.qualified(table)} DROP FOREIGN KEY ${my.quote(name)}`,
  dropIndex: (table, name) =>
    `ALTER TABLE ${my.qualified(table)} DROP INDEX ${my.quote(name)}`,
  dropKeys: (table, keys) =>
    statement(my.qualified(table), keys.map(myDropKey)),
  renameTable: (from, to) => [
    `RENAME TABLE ${my.qualified(from)} TO ${my.qualified(to)}`,
  ],
  renameColumn: (table, from, to) =>
    `ALTER TABLE ${my.qualified(table)} RENAME COLUMN ${my.quote(from)} TO ${my.quote(to)}`,
  renameKey: (table, key, to) => [
    `ALTER TABLE ${my.qualified(table)} RENAME INDEX ${my.quote(key.name)} TO ${my.quote(to)}`,
  ],
  // Never asked: MySQL makes a foreign key anew (`renamesForeignKey`).
  renameConstraint: (table, from) => mysqlAlter.dropForeignKey(table, from),
  dropColumn: (table, { name }) =>
    `ALTER TABLE ${my.qualified(table)} DROP COLUMN ${my.quote(name)}`,
  commentKey: (table, key) => ({
    text: `ALTER TABLE ${my.qualified(table)} ${myDropKey(key)}, ${myAddKey(key)}`,
    apart: true,
  }),
  alterTable({ before, after, kept, dropKeys, changes, added, addKeys }) {
    const line = (column: DdlColumn) =>
      my.columnLine({ ...column, notNull: required(after, column) });
    const parts = dropKeys.map(myDropKey);
    for (const column of kept) {
      // MySQL lets only a column of a key count, and only one.
      if (!AUTO.test(column.type)) continue;
      parts.push(
        `MODIFY COLUMN ${my.columnLine({
          ...column,
          type: mysql.foreignKeyType(column.type).text,
          notNull: required(before, column),
        })}`,
      );
    }
    for (const { after: column } of changes) {
      parts.push(`MODIFY COLUMN ${line(column)}`);
    }
    for (const column of added) parts.push(`ADD COLUMN ${line(column)}`);
    for (const key of addKeys) parts.push(myAddKey(key));
    if (before.comment !== after.comment) {
      parts.push(`COMMENT = ${my.literal(after.comment)}`);
    }
    return statement(my.qualified(after), parts);
  },
  implicitIndexes(side) {
    const tables = new Map(side.tables.map((one) => [one.key, one.table]));
    const made = new Map<string, DdlForeignKey[]>();
    const out = new Map<DdlForeignKey, { owner: DdlForeignKey }>();
    const starts = (list: readonly string[], with_: readonly string[]) =>
      with_.every((name, at) => list[at] === name);
    for (const key of side.foreignKeys) {
      const at = placeKey(key.table);
      const table = tables.get(at);
      if (!table) continue;
      if (keysOf(table).some((one) => starts(one.columns, key.columns))) {
        continue;
      }
      const own = made.get(at) ?? [];
      const owner = own.find(
        (one) =>
          one.columns.length > key.columns.length &&
          starts(one.columns, key.columns),
      );
      out.set(key, { owner: owner ?? key });
      if (owner !== undefined) continue;
      // MySQL drops an index of its own that the new one covers, the same too.
      for (const [other, link] of out) {
        if (
          placeKey(other.table) === at &&
          starts(key.columns, other.columns)
        ) {
          link.owner = key;
        }
      }
      made.set(at, [
        ...own.filter((one) => !starts(key.columns, one.columns)),
        key,
      ]);
    }
    return out;
  },
};

export const alterWords: Readonly<Record<DdlAlterDialect, AlterWords>> = {
  postgresql: postgresqlAlter,
  mysql: mysqlAlter,
  sqlserver: sqlserverAlter,
  oracle: oracleAlter,
  sqlite: sqliteAlter,
};
