import type { DataType, ReferentialAction } from '../../model/types.js';
import type {
  DdlColumn,
  DdlDialect,
  DdlForeignKey,
  DdlKey,
  DdlTable,
  DdlTypeMapping,
} from '../types.js';
import { asciiLower, asWritten, trimSpaces, untouchable } from './raw-type.js';
import { utf8Hex } from './utf8-hex.js';

/** SQLite (`docs/specs/ddl-sqlite.md`). */

const quote = (name: string): string => `"${name.replaceAll('"', '""')}"`;
const list = (names: readonly string[]): string => names.map(quote).join(', ');
const literal = (text: string): string => `'${text.replaceAll("'", "''")}'`;

const over = (reason: string): DdlTypeMapping => ({ unsupported: reason });

/** SQLite keeps any name as a type and looks at its letters: these are names people know, of the right affinity. */
function mapType(type: DataType): DdlTypeMapping {
  const { length, precision, scale } = type;
  const digits = precision === undefined ? '' : `(${precision})`;
  switch (type.base) {
    case 'string':
      return { text: length === undefined ? 'text' : `varchar(${length})` };
    case 'integer':
      return { text: 'integer' };
    case 'decimal': {
      if (precision === undefined && scale !== undefined) {
        return over('a scale needs a precision');
      }
      const text = `decimal${precision === undefined ? '' : `(${precision}${scale === undefined ? '' : `,${scale}`})`}`;
      return precision !== undefined && precision > 15
        ? {
            text,
            note: 'sqlite keeps a decimal as a floating point number, exact to 15 digits',
          }
        : { text };
    }
    case 'float':
      return { text: 'real' };
    case 'boolean':
      return { text: 'boolean' };
    case 'date':
      return { text: 'date' };
    case 'time':
      return { text: `time${digits}` };
    case 'datetime':
      return { text: `datetime${digits}` };
    case 'binary':
      return { text: 'blob' };
    // `json` would make a number of the text `1`.
    case 'json':
      return { text: 'text' };
    case 'uuid':
      return { text: 'char(36)' };
  }
}

const COUNTS = /\s*\bautoincrement\b/i;
/** The key is written apart. */
const KEY = /\s*\bprimary\s+key\b/i;

/** A raw type without what is written in the primary key. */
const bareType = (type: string): string =>
  untouchable(type)
    ? type
    : trimSpaces(type.replace(KEY, '').replace(COUNTS, ''));

const counts = (type: string): boolean =>
  !untouchable(type) && COUNTS.test(type);

function typeProblem(
  { name, type }: DdlColumn,
  primaryKey: DdlKey | undefined,
): string | undefined {
  if (!counts(type)) return undefined;
  if (asciiLower(bareType(type)) !== 'integer') {
    return 'AUTOINCREMENT is only for the type INTEGER';
  }
  return primaryKey?.columns.length === 1 && primaryKey.columns[0] === name
    ? undefined
    : 'AUTOINCREMENT is only for the one column of the primary key';
}

/** Which values a type keeps apart (SQLite's own five rules; the three of numbers compare alike). */
function comparableType(text: string): string {
  const type = asciiLower(text);
  if (type.includes('int')) return 'number';
  if (/char|clob|text/.test(type)) return 'text';
  return type === '' || type.includes('blob') ? 'blob' : 'number';
}

/** The words a default may have that are no call. */
const WORDS = new Set(
  (
    'null true false current_date current_time current_timestamp and or not is isnull notnull in like glob between ' +
    'escape collate nocase binary rtrim case when then else end distinct from'
  ).split(' '),
);

/** The functions a default can call, and the words before a bracket that are none. */
const FUNCTIONS = new Set(
  (
    'abs changes char coalesce concat concat_ws format glob hex if ifnull iif instr last_insert_rowid length like ' +
    'likelihood likely lower ltrim max min nullif octet_length printf quote random randomblob replace round rtrim ' +
    'sign soundex sqlite_compileoption_get sqlite_compileoption_used sqlite_source_id sqlite_version substr substring ' +
    'total_changes trim typeof unhex unicode unistr unistr_quote unlikely upper zeroblob ' +
    'date time datetime julianday unixepoch strftime timediff ' +
    'acos acosh asin asinh atan atan2 atanh ceil ceiling cos cosh degrees exp floor ln log log10 log2 mod pi pow ' +
    'power radians sin sinh sqrt tan tanh trunc ' +
    'json jsonb json_array jsonb_array json_array_length json_error_position json_extract jsonb_extract json_insert ' +
    'jsonb_insert json_object jsonb_object json_patch jsonb_patch json_pretty json_quote json_remove jsonb_remove ' +
    'json_replace jsonb_replace json_set jsonb_set json_type json_valid ' +
    'and or as between case cast else escape in is not or then when varchar decimal numeric'
  ).split(' '),
);

const NUMBER = /^\s*[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?\s*$/i;

function defaultProblem(
  { name: column, type, mapped, default: value }: DdlColumn,
  primaryKey?: DdlKey,
): string | undefined {
  if (value === undefined) return undefined;
  if (
    primaryKey?.columns.length === 1 &&
    primaryKey.columns[0] === column &&
    asciiLower(bareType(type)) === 'integer'
  ) {
    return 'an INTEGER primary key numbers its rows itself, so the default is never used';
  }
  if (value.kind === 'string') {
    const moment = /^(?:date|time|datetime)$/.test(mapped?.base ?? '');
    return moment && NUMBER.test(value.value)
      ? 'a text of digits becomes a number in the column'
      : undefined;
  }
  if (value.kind !== 'expression') return undefined;
  const code = value.text
    .replace(/(?:\bx)?'(?:[^']|'')*'/gi, "''")
    .replace(/\bas\s+[\w ]+(?:\(\s*\d+(?:\s*,\s*\d+)?\s*\))?(?=\s*\))/gi, '');
  if (code.includes('::')) return 'sqlite has no ::, so the table is refused';
  for (const [, name, call] of code.matchAll(
    /(?<![\w.$"`[])([A-Za-z_][\w$.]*)\s*(\()?/g,
  )) {
    const word = asciiLower(name!);
    if (call === undefined) {
      if (!WORDS.has(word)) {
        return `sqlite takes no ${name} in a default, so the table is refused`;
      }
    } else if (word.startsWith('current_')) {
      return `sqlite takes no brackets after ${name}, so the table is refused`;
    } else if (!FUNCTIONS.has(word)) {
      return `sqlite has no function ${name}, so a row that leaves the column to it is refused`;
    }
  }
  return /\b(?:max|min)\s*\([^(),]*\)/i.test(code)
    ? 'max and min of one value are not for a default, so a row that leaves the column to it is refused'
    : undefined;
}

function defaultText({ default: given, mapped }: DdlColumn): string {
  const value = given!;
  switch (value.kind) {
    case 'string':
      return mapped?.base === 'binary'
        ? `x'${utf8Hex(value.value)}'`
        : literal(value.value);
    case 'boolean':
      return value.value ? '1' : '0';
    case 'number':
      return value.text;
    default:
      return `(${value.text})`;
  }
}

/**
 * A comment right after what it is of, before the comma: SQLite keeps it in
 * the text of the table, and there it stays with its column when
 * `ALTER TABLE` adds or drops one.
 */
const comment = (text: string | undefined): string =>
  text === undefined || text.trim() === ''
    ? ''
    : ` /* ${text.replace(/\r\n?/g, '\n').replaceAll('*/', '* /')} */`;

const columnLine = (column: DdlColumn): string =>
  `${quote(column.name)} ${bareType(column.type)}` +
  (column.notNull ? ' NOT NULL' : '') +
  (column.default === undefined ? '' : ` DEFAULT ${defaultText(column)}`);

const createIndex = (table: string, index: DdlKey): string =>
  `CREATE INDEX ${quote(index.name)} ON ${quote(table)} (${list(index.columns)}${comment(index.comment)})`;

/** A foreign key, of `(…)` or of the column it is written with. */
const references = (key: DdlForeignKey, columns = ''): string =>
  `CONSTRAINT ${quote(key.name)} ${columns}REFERENCES ${quote(key.references.name)} (${list(key.referencedColumns)})` +
  (key.onDelete === undefined ? '' : ` ON DELETE ${key.onDelete}`) +
  (key.onUpdate === undefined ? '' : ` ON UPDATE ${key.onUpdate}`);

const foreignKeyLine = (key: DdlForeignKey): string =>
  references(key, `FOREIGN KEY (${list(key.columns)}) `);

function createTable(
  table: DdlTable,
  foreignKeys: readonly DdlForeignKey[] = [],
): string[] {
  const lines: [string, string | undefined][] = table.columns.map((column) => [
    columnLine(column),
    column.comment,
  ]);
  const { primaryKey } = table;
  if (primaryKey !== undefined) {
    const auto = table.columns.some(
      (column) => column.name === primaryKey.columns[0] && counts(column.type),
    );
    lines.push([
      `CONSTRAINT ${quote(primaryKey.name)} PRIMARY KEY (${list(primaryKey.columns)}${auto ? ' AUTOINCREMENT' : ''})`,
      primaryKey.comment,
    ]);
  }
  for (const key of table.uniqueKeys) {
    lines.push([
      `CONSTRAINT ${quote(key.name)} UNIQUE (${list(key.columns)})`,
      key.comment,
    ]);
  }
  for (const key of foreignKeys) lines.push([foreignKeyLine(key), undefined]);
  const body = lines.map(
    ([line, text], at) =>
      `  ${line}${comment(text)}${at < lines.length - 1 ? ',' : ''}\n`,
  );
  return [
    `CREATE TABLE ${quote(table.name)} (${comment(table.comment)}\n${body.join('')})`,
    ...table.indexes.map((index) => createIndex(table.name, index)),
  ];
}

const ACTIONS: Readonly<Record<ReferentialAction, string>> = {
  cascade: 'CASCADE',
  restrict: 'RESTRICT',
  'set-null': 'SET NULL',
  'set-default': 'SET DEFAULT',
  none: 'NO ACTION',
};

export const sqliteWords = {
  quote,
  list,
  literal,
  defaultText,
  columnLine,
  bareType,
  counts,
  comment,
  createIndex,
  references,
} as const;

/** The built-in SQLite dialect (`docs/specs/ddl-sqlite.md`). */
export const sqlite: DdlDialect = {
  id: 'sqlite',
  // None but the length of a statement.
  identifierLimit: { max: 1_000_000, unit: 'bytes' },
  nameGroups: [
    { within: 'schema', kinds: ['table', 'index'] },
    { within: 'table', kinds: ['primaryKey', 'uniqueKey', 'foreignKey'] },
  ],
  foreignKeysInTable: true,
  noSchemas: true,
  comparesClasses: true,
  nameKey: asciiLower,
  identifierProblem: (name, kind) =>
    (kind === 'table' || kind === 'index') &&
    asciiLower(name).startsWith('sqlite_')
      ? 'starts with sqlite_, which is reserved'
      : undefined,
  mapType,
  typeProblem,
  defaultProblem,
  foreignKeyType: (text) =>
    untouchable(text)
      ? asWritten(text, ['autoincrement'])
      : { text: bareType(text) || text },
  comparableType,
  referentialAction: (action) => ({ text: ACTIONS[action] }),
  createTable,
  addForeignKey: () => {
    throw new Error('sqlite adds no foreign key to a table there');
  },
};
