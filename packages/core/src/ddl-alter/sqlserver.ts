import { sqlserver, sqlserverWords } from '../ddl/dialects/sqlserver.js';
import { isIdentity, wholeType } from '../ddl/dialects/sqlserver-type.js';
import type { DdlColumn } from '../ddl/types.js';
import { type AlterKey, required } from './pairs.js';
import type { AlterLimit, AlterWords, Place } from './words.js';

/** `ALTER` for SQL Server (`docs/specs/ddl-sqlserver-alter.md`). */

const ms = sqlserverWords;
const { literal, quote, qualified } = ms;

const isComputed = (type: string): boolean => /^\s*as\b/i.test(type);
const ROWGUIDCOL = /\browguidcol\b/i;

/** The type without what counts and without `ROWGUIDCOL`, as `ALTER COLUMN` has it. */
const bareType = (type: string): string => sqlserver.foreignKeyType(type).text;
const bareKey = (type: string): string => wholeType(bareType(type));

const typeKey = (type: string): string => wholeType(type.trim());

/** `sp_rename` reads its first name as code, its second as it is. */
const rename = (
  path: readonly string[],
  to: string,
  kind: 'OBJECT' | 'COLUMN' | 'INDEX',
): string =>
  `EXEC sys.sp_rename ${literal(path.map(quote).join('.'))}, ${literal(to)}, N'${kind}'`;

const pathOf = ({ schema, name }: Place): string[] => [
  schema ?? ms.defaultSchema,
  name,
];

const renameKey = (table: Place, key: AlterKey, to: string): string[] => [
  key.kind === 'index'
    ? rename([...pathOf(table), key.name], to, 'INDEX')
    : rename([pathOf(table)[0]!, key.name], to, 'OBJECT'),
];

/** The server names a default itself, so its name is asked for. */
const dropDefault = (table: Place, name: string): string =>
  `SET @sql = (SELECT ${literal(`ALTER TABLE ${qualified(table)} DROP CONSTRAINT `)} + QUOTENAME(d.name) FROM sys.default_constraints d JOIN sys.columns c ON c.object_id = d.parent_object_id AND c.column_id = d.parent_column_id WHERE d.parent_object_id = OBJECT_ID(${literal(qualified(table))}) AND c.name = ${literal(name)}); EXEC (@sql)`;

type Family =
  | 'number'
  | 'date'
  | 'time'
  | 'moment'
  | 'old moment'
  | 'text'
  | 'old text'
  | 'binary'
  | 'uuid'
  | 'xml'
  | 'image'
  | 'variant'
  | 'special';

const FAMILY: Readonly<Record<string, Family>> = {
  tinyint: 'number',
  smallint: 'number',
  int: 'number',
  bigint: 'number',
  bit: 'number',
  decimal: 'number',
  numeric: 'number',
  money: 'number',
  smallmoney: 'number',
  float: 'number',
  real: 'number',
  date: 'date',
  time: 'time',
  datetime2: 'moment',
  datetimeoffset: 'moment',
  datetime: 'old moment',
  smalldatetime: 'old moment',
  char: 'text',
  varchar: 'text',
  nchar: 'text',
  nvarchar: 'text',
  sysname: 'text',
  text: 'old text',
  ntext: 'old text',
  binary: 'binary',
  varbinary: 'binary',
  uniqueidentifier: 'uuid',
  xml: 'xml',
  image: 'image',
  sql_variant: 'variant',
  hierarchyid: 'special',
  geometry: 'special',
  geography: 'special',
};

/** What each becomes without `CONVERT`: the server's own answers (2022). */
const BECOMES: Readonly<Record<Family, readonly Family[]>> = {
  number: ['number', 'old moment', 'text', 'binary', 'variant'],
  date: ['date', 'moment', 'old moment', 'text', 'variant'],
  time: ['time', 'moment', 'old moment', 'text', 'variant'],
  moment: ['moment', 'old moment', 'date', 'time', 'text', 'variant'],
  'old moment': ['old moment', 'moment', 'date', 'time', 'text', 'variant'],
  text: [
    'text',
    'number',
    'date',
    'time',
    'moment',
    'old moment',
    'old text',
    'uuid',
    'xml',
    'image',
    'variant',
    'special',
  ],
  // `text` does not become `ntext`, nor back.
  'old text': ['text', 'xml'],
  binary: [
    'binary',
    'number',
    'old moment',
    'text',
    'uuid',
    'xml',
    'image',
    'variant',
    'special',
  ],
  uuid: ['uuid', 'text', 'binary', 'variant'],
  xml: ['xml', 'text', 'binary'],
  image: ['binary'],
  variant: [],
  special: [],
};

const nameOf = (type: string): string =>
  /^\s*\[?(\w+)/.exec(wholeType(type))?.[1]?.toLowerCase() ?? '';
const familyOf = (type: string): Family | undefined => {
  const name = nameOf(type);
  return Object.hasOwn(FAMILY, name) ? FAMILY[name] : undefined;
};

function limit(before: DdlColumn, after: DdlColumn): AlterLimit | undefined {
  const [x, y] = [before.type, after.type];
  const no = (reason: string, whole = true) => ({ reason, whole });
  if (isComputed(x) && isComputed(y)) return undefined;
  if (isComputed(x) !== isComputed(y)) {
    return no('SQL Server makes no computed column of another, nor back');
  }
  if (/\b(?:masked|encrypted)\s+with\b/i.test(`${x} ${y}`)) {
    return no('a masked or encrypted column needs a statement of its own');
  }
  if (/^\s*\[?(?:rowversion|timestamp)\b/i.test(x + ' ')) {
    return no('SQL Server does not alter a rowversion');
  }
  if (/^\s*\[?(?:rowversion|timestamp)\b/i.test(y + ' ')) {
    return no('SQL Server makes no column a rowversion');
  }
  const [from, to] = [bareType(x), bareType(y)];
  const [a, b] = [familyOf(from), familyOf(to)];
  const changes = bareKey(x) !== bareKey(y);
  const converts =
    a === undefined ||
    b === undefined ||
    (BECOMES[a].includes(b) &&
      !(a === 'binary' && /^(?:float|real)$/.test(nameOf(to))) &&
      !(b === 'image' && isUnicode(from)) &&
      !(b === 'variant' && lengthOf(from) === MAX && /\(max\)/.test(from)));
  if (changes && !converts) {
    return no('SQL Server does not convert the one to the other by itself');
  }
  const counts = isIdentity(x);
  const whole = /^(?:(?:tiny|small|big)?int|(?:decimal|numeric)\(\d+,0\))$/;
  if (counts && !whole.test(wholeType(to))) {
    return no('a column with IDENTITY holds whole numbers only');
  }
  if (typeKey(identityOf(x)) === typeKey(identityOf(y))) return undefined;
  return no(
    'SQL Server gives, takes or changes no IDENTITY of a column',
    false,
  );
}

const identityOf = (type: string): string =>
  isIdentity(type)
    ? (/\bidentity\b(?:\([^)]*\))?(?: not for replication)?/i.exec(
        wholeType(type),
      )?.[0] ?? '')
    : '';

/** What a type of one's own says of NULL (`bigint NULL`), which is written apart. */
const NULLS = /\s+(not\s+)?null\s*$/i;

/** The code page of a collation: what compares otherwise keeps the letters. */
const pageOf = (type: string): string =>
  (/\bcollate\s+(\w+)/i.exec(type)?.[1] ?? '')
    .toLowerCase()
    .replace(/_(?:c[is]|a[is]|k[is]|w[is]|vss|sc|bin2?)(?=_|$)/g, '');

/** Digits of the seconds; `datetime` keeps about three and `smalldatetime` none. */
const secondsOf = (type: string): number => {
  const name = nameOf(type);
  if (name === 'datetime') return 3;
  if (name === 'smalldatetime') return -1;
  return Number(/\((\d+)\)/.exec(wholeType(type))?.[1] ?? 7);
};

const MAX = 2 ** 31;
const lengthOf = (type: string): number => {
  const text = wholeType(type);
  if (/\(max\)/.test(text)) return MAX;
  if (nameOf(type) === 'sysname') return 128;
  return Number(/\((\d+)\)/.exec(text)?.[1] ?? MAX);
};
const isUnicode = (type: string): boolean =>
  /^(?:n(?:var)?char|ntext|sysname)$/.test(nameOf(type));

/** To another kind of type; of one's own type nothing is known. */
const another = (to: Family | undefined) =>
  to === undefined ? undefined : 'converted';

const valuesOf: AlterWords['valuesOf'] = (from, to) => {
  // A computed column has no values of its own, and SPARSE is how they are kept.
  const kept = (type: string) => bareKey(type.replace(/\s+sparse\b/i, ''));
  if (kept(from) === kept(to) || isComputed(from)) return 'wider';
  const [a, b] = [familyOf(from), familyOf(to)];
  const [x, y] = [nameOf(from), nameOf(to)];
  if (a === 'text' || a === 'old text') {
    if (b !== 'text' && b !== 'old text') return another(b);
    // What the code page has not becomes `?`.
    if (isUnicode(from) && !isUnicode(to)) return 'values-cut';
    if (!isUnicode(from) && !isUnicode(to) && pageOf(from) !== pageOf(to)) {
      return 'values-cut';
    }
    return lengthOf(to) < lengthOf(from) ? 'length-reduced' : 'wider';
  }
  if (a === 'binary' && b === 'binary') {
    if (lengthOf(to) < lengthOf(from)) return 'length-reduced';
    const fills =
      y === 'binary' && (x !== 'binary' || lengthOf(to) > lengthOf(from));
    return fills ? 'zeros-added' : 'wider';
  }
  if (a === 'moment' || a === 'old moment') {
    if (b === 'date' || b === 'time') return 'values-cut';
    if (b !== 'moment' && b !== 'old moment') return another(b);
    // The offset goes, or one of zero comes.
    if (x === 'datetimeoffset' && y !== x) return 'values-cut';
    if (y === 'datetimeoffset' && y !== x) return 'type-changed';
    // `datetime` counts in steps of 1/300 second.
    const digits = y === 'datetime' && x !== y ? 2 : secondsOf(to);
    if (digits < secondsOf(from)) return 'values-cut';
    return b === 'old moment' && a === 'moment' ? 'type-changed' : 'wider';
  }
  if (a === 'time' && b === 'time') {
    return secondsOf(to) < secondsOf(from) ? 'values-cut' : 'wider';
  }
  // A day has a moment of its own.
  if (a === 'date' && (b === 'moment' || b === 'old moment')) return undefined;
  if (a !== 'number' || b !== 'number') return a && another(b);
  // Any number but zero is 1.
  if (y === 'bit' && x !== 'bit') return 'values-cut';
  const scaleOf = (type: string, name: string) =>
    /money$/.test(name)
      ? 4
      : Number(/,(\d+)\)/.exec(wholeType(type))?.[1] ?? 0);
  if (
    /^(?:decimal|numeric|(?:small)?money)$/.test(x) &&
    !/^(?:float|real)$/.test(y)
  ) {
    // Rounded without an error.
    if (scaleOf(to, y) < scaleOf(from, x)) return 'values-cut';
  }
  if (x === 'float' && y === 'float') {
    const single = (type: string) =>
      Number(/\((\d+)\)/.exec(wholeType(type))?.[1]) <= 24;
    return single(to) && !single(from) ? 'values-cut' : 'wider';
  }
  if (x === 'float' && y === 'real') return 'values-cut';
  const inexact = /^(?:float|real)$/;
  const money = /money$/;
  if (
    (money.test(x) && inexact.test(y)) ||
    (inexact.test(x) && money.test(y))
  ) {
    return 'values-cut';
  }
  if (x === 'real' && y === 'float') return 'wider';
  return undefined;
};

export const sqlserverAlter: AlterWords = {
  keysFirst: true,
  mergesKeys: false,
  childIndex: false,
  holds: ({ before, after, notNull }) =>
    notNull ||
    (isComputed(before.type)
      ? typeKey(before.type) !== typeKey(after.type)
      : bareKey(before.type) !== bareKey(after.type)),
  everyKeyHolds: true,
  limit,
  keyable: ({ type, notNull }, kind) =>
    !isComputed(type) &&
    !/\(max\)/.test(wholeType(type)) &&
    !['old text', 'xml', 'image'].includes(familyOf(type) ?? '') &&
    !/^(?:geometry|geography)$/.test(nameOf(type)) &&
    (kind !== 'primary' || notNull || isIdentity(type)),
  keyNamesInSchema: (kind) => kind !== 'index',
  linkNamesInSchema: true,
  namesPrimaryKey: true,
  // Made anew: their names are in one group with those of tables and keys.
  renamesForeignKey: false,
  frame: {
    begin: [
      'SET XACT_ABORT ON;',
      'DECLARE @sql nvarchar(max);',
      'BEGIN TRY',
      'BEGIN TRANSACTION;',
    ],
    end: [
      'COMMIT;',
      'END TRY',
      'BEGIN CATCH',
      '  IF @@TRANCOUNT > 0 ROLLBACK;',
      '  THROW;',
      'END CATCH;',
    ],
  },
  schemaOf: (schema) =>
    schema === undefined || schema.toLowerCase() === ms.defaultSchema
      ? ''
      : schema,
  movesApart: true,
  countsOnce: { counts: isIdentity, stops: false },
  // The two must have one type.
  linkType: (type) =>
    wholeType(
      bareType(type.replace(/\s+masked\s+with\s*\(.*\)/i, '')),
    ).toLowerCase(),
  keepsCounting: true,
  impliedSize: new Map(),
  nameKey: sqlserver.nameKey,
  typeKey,
  defaultKey: (column) =>
    column.default === undefined ? '' : ms.defaultText(column),
  // A rowversion and a computed column make their own values too.
  isAuto: (type) =>
    isIdentity(type) ||
    isComputed(type) ||
    /^\s*(?:rowversion|timestamp)\s*$/i.test(type),
  bareType: (type) => wholeType(bareType(type)),
  valuesOf,
  bitsPadRight: false,
  action: (text) => text ?? 'NO ACTION',
  qualified,
  dropForeignKey: (table, name) =>
    `ALTER TABLE ${qualified(table)} DROP CONSTRAINT ${quote(name)}`,
  dropIndex: (table, name) =>
    `DROP INDEX ${quote(name)} ON ${qualified(table)}`,
  dropKeys: (table, keys) =>
    keys.map(({ kind, name }) =>
      kind === 'index'
        ? `DROP INDEX ${quote(name)} ON ${qualified(table)}`
        : `ALTER TABLE ${qualified(table)} DROP CONSTRAINT ${quote(name)}`,
    ),
  // One of the two at a time (`movesApart`).
  renameTable: (from, to) => [
    sqlserverAlter.schemaOf(from.schema) === sqlserverAlter.schemaOf(to.schema)
      ? rename(pathOf(from), to.name, 'OBJECT')
      : `ALTER SCHEMA ${quote(to.schema ?? ms.defaultSchema)} TRANSFER ${qualified(from)}`,
  ],
  renameColumn: (table, from, to) =>
    rename([...pathOf(table), from], to, 'COLUMN'),
  renameKey,
  renameConstraint: (table, from, to) =>
    rename([pathOf(table)[0]!, from], to, 'OBJECT'),
  dropColumn: (table, column) => {
    const drop = `ALTER TABLE ${qualified(table)} DROP COLUMN ${quote(column.name)}`;
    return column.default === undefined
      ? drop
      : `${dropDefault(table, column.name)};\n${drop}`;
  },
  commentKey: (table, { name, comment = '' }, earlier) => ({
    text: describe(table, earlier.comment ?? '', comment, {
      kind: 'INDEX',
      name,
    }),
  }),
  alterTable({ before, after, kept, changes, added, addKeys }) {
    const table = qualified(after);
    const out: string[] = [];
    const alter = (rest: string) => out.push(`ALTER TABLE ${table} ${rest}`);
    const anew = changes.filter(
      ({ before: x, type, notNull, limit: held }) =>
        isComputed(x.type) && !held && (type || notNull),
    );
    // One column of a table may be the ROWGUIDCOL, one that waits for its `DROP` too.
    const guid = (one: DdlColumn) => ROWGUIDCOL.test(one.type);
    if (added.some(guid) || changes.some((one) => guid(one.after))) {
      for (const one of kept.filter(guid)) {
        alter(`ALTER COLUMN ${quote(one.name)} DROP ROWGUIDCOL`);
      }
    }
    for (const { before: x, after: y } of changes) {
      if (guid(x) && !guid(y)) {
        alter(`ALTER COLUMN ${quote(y.name)} DROP ROWGUIDCOL`);
      }
    }
    // A computed column holds the columns it reads.
    for (const { after: y } of anew) alter(`DROP COLUMN ${quote(y.name)}`);
    for (const change of changes) {
      const { before: x, after: y, limit: held } = change;
      if (held?.whole || isComputed(x.type)) continue;
      const column = quote(y.name);
      const retyped = bareKey(x.type) !== bareKey(y.type);
      // The server alters no type under a default.
      // A column that counts takes none, and one that does not begin to keeps its own.
      const wanted = isIdentity(x.type)
        ? undefined
        : held && isIdentity(y.type)
          ? x
          : y;
      const differs =
        (wanted ? sqlserverAlter.defaultKey(wanted) : '') !==
        sqlserverAlter.defaultKey(x);
      const aside = x.default !== undefined && (retyped || differs);
      if (aside) out.push(dropDefault(after, y.name));
      if (retyped || change.notNull) {
        // Without NULL or NOT NULL the column takes NULL.
        const own = NULLS.exec(y.type);
        const notNull =
          required(after, y) || isIdentity(x.type) || own?.[1] !== undefined;
        alter(
          `ALTER COLUMN ${column} ${bareType(y.type).replace(NULLS, '')} ${notNull ? 'NOT NULL' : 'NULL'}`,
        );
      }
      if (guid(y) && !guid(x)) alter(`ALTER COLUMN ${column} ADD ROWGUIDCOL`);
      if (wanted?.default !== undefined && (aside || differs)) {
        alter(`ADD DEFAULT ${ms.defaultText(wanted)} FOR ${column}`);
      }
    }
    const last = (one: DdlColumn) => Number(isComputed(one.type));
    for (const column of [...added, ...anew.map((one) => one.after)].sort(
      (a, b) => last(a) - last(b),
    )) {
      const add = `ADD ${ms.columnLine(column)}`;
      if (isComputed(column.type)) {
        // By itself: it may read a column that is not there before the draft.
        out.push(`EXEC (${literal(`ALTER TABLE ${table} ${add}`)})`);
        continue;
      }
      // As in the other DBMSs the rows there get the default.
      alter(`${add}${column.default === undefined ? '' : ' WITH VALUES'}`);
    }
    for (const { kind, name, columns } of addKeys) {
      if (kind === 'index') continue;
      alter(
        `ADD CONSTRAINT ${quote(name)} ${kind === 'primary' ? 'PRIMARY KEY' : 'UNIQUE'} (${ms.list(columns)})`,
      );
    }
    for (const { kind, name, columns } of addKeys) {
      if (kind !== 'index') continue;
      out.push(`CREATE INDEX ${quote(name)} ON ${table} (${ms.list(columns)})`);
    }
    const say = (...given: Parameters<typeof describe>) => {
      if (given[1] !== given[2]) out.push(describe(...given));
    };
    say(after, before.comment, after.comment);
    for (const change of changes) {
      const was = anew.includes(change) ? '' : change.before.comment;
      const { name, comment } = change.after;
      say(after, was, comment, { kind: 'COLUMN', name });
    }
    for (const { name, comment } of added) {
      say(after, '', comment, { kind: 'COLUMN', name });
    }
    for (const { name, comment = '' } of addKeys) {
      say(after, '', comment, { kind: 'INDEX', name });
    }
    return out;
  },
  implicitIndexes: () => new Map(),
};

function describe(
  table: Place,
  was: string,
  now: string,
  inside?: { kind: 'COLUMN' | 'INDEX'; name: string },
): string {
  const what = was === '' ? 'add' : now === '' ? 'drop' : 'update';
  return ms.property(what, table, now, inside);
}
