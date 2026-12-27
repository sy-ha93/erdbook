import { importDdl, type ReadonlyModel } from '@erdbook/core';
import type { Attribute } from './names';
import { typeText } from './types';
import type { Dialect } from './ddl';

type DataType = NonNullable<Attribute['type']>;
type Base = DataType['base'];

/** What a type cell's text means (appendix C.3). */
export type TypeEdit =
  | { kind: 'clear' }
  | { kind: 'domain'; domain: string }
  /** `types`: the DBMS types an SQL type needs besides, as `bigint` does. */
  | { kind: 'type'; type: DataType; types?: Record<string, string> }
  | { kind: 'invalid' };

/** The text under a type cell the parser could not read (appendix C.3, E.4). */
export const TYPE_TEXT_ERROR =
  '타입을 읽지 못했습니다. 예: varchar(100), bigint, decimal(12,2), 또는 도메인 이름';

/** The arguments each base takes: a length, a precision, or a precision and a scale. */
const ARGUMENTS: Record<Base, 'none' | 'length' | 'precision' | 'scale'> = {
  string: 'length',
  binary: 'length',
  decimal: 'scale',
  float: 'precision',
  time: 'precision',
  datetime: 'precision',
  integer: 'none',
  boolean: 'none',
  date: 'none',
  json: 'none',
  uuid: 'none',
};

const isBase = (text: string): text is Base => Object.hasOwn(ARGUMENTS, text);

const TYPE_PATTERN = /^([a-z]+)(?:\((\d+)(?:,\s*(\d+))?\))?$/;

/** A digit run as a safe integer of at least `least`, else `undefined`. */
function count(digits: string, least: number): number | undefined {
  const value = Number(digits);
  return Number.isSafeInteger(value) && value >= least ? value : undefined;
}

function domains(model: ReadonlyModel) {
  return model.dictionaries.flatMap(({ data }) => data.domains ?? []);
}

/** The domain whose name is `text` (the first), else the one whose ID is. */
function domainFor(model: ReadonlyModel, text: string): string | undefined {
  const all = domains(model);
  return (
    all.find((domain) => domain.name === text)?.id ??
    all.find((domain) => domain.id === text)?.id
  );
}

function logicalType(text: string): DataType | undefined {
  const match = TYPE_PATTERN.exec(text);
  if (match === null) return undefined;
  const [, base = '', first, second] = match;
  if (!isBase(base)) return undefined;
  const takes = ARGUMENTS[base];
  if (first === undefined) return { base };
  if (takes === 'none') return undefined;
  const leading = count(first, 1);
  if (leading === undefined) return undefined;
  if (second === undefined) {
    return takes === 'length'
      ? { base, length: leading }
      : { base, precision: leading };
  }
  if (takes !== 'scale') return undefined;
  const scale = count(second, 0);
  return scale === undefined ? undefined : { base, precision: leading, scale };
}

const SQLSERVER_TYPE =
  /^(\w+)(?: ?\( ?(\d+|max) ?(?:, ?(\d+) ?)?\))?( identity(?: ?\( ?-?\d+ ?, ?-?\d+ ?\))?)?$/;
/** Names other DBMSs have too: read as theirs. */
const SHARED_NAMES: ReadonlySet<string> = new Set([
  'date',
  'datetime',
  'json',
  'time',
  'timestamp',
]);

/** A SQL Server type as the import reads it, and its text where the logical type gives another. */
function sqlserverType(
  given: string,
): { type: DataType; text?: string } | undefined {
  const name = SQLSERVER_TYPE.exec(given)?.[1];
  if (name === undefined || SHARED_NAMES.has(name)) return undefined;
  const read = importDdl(`CREATE TABLE t (c ${given})`, 'sqlserver', {
    subjectAreas: false,
  });
  const column = read.model?.entities[0]?.data.attributes[0];
  if (read.issues.length > 0 || column?.type === undefined) return undefined;
  const text = column.physical?.types?.sqlserver;
  return text === undefined
    ? { type: column.type }
    : { type: column.type, text };
}

const ORACLE_TYPE =
  /^([a-z]\w*(?: day)?)(?: ?\( ?(\d+) ?(?:, ?(-?\d+) ?)?(?:(?:char|byte) ?)?\))?((?: to second(?: ?\( ?\d ?\))?| with(?: local)? time zone)?)$/;

/** An Oracle type, and its text where the logical type gives another (`docs/specs/ddl-oracle.md`). */
function oracleType(
  given: string,
): { type: DataType; text?: string } | undefined {
  const [, name = '', a, b, tail = ''] = ORACLE_TYPE.exec(given) ?? [];
  const n = a === undefined ? undefined : Number(a);
  if (tail !== '' && name !== 'timestamp' && name !== 'interval day') {
    return undefined;
  }
  if (n === 0 && name !== 'interval day' && name !== 'timestamp') {
    return undefined;
  }
  const sized = n === undefined ? {} : { length: n };
  const text = given;
  switch (name) {
    case 'bigint':
      return n === undefined
        ? { type: { base: 'integer' }, text: 'number(19)' }
        : undefined;
    case 'number': {
      if (n !== undefined && n > 38) return undefined;
      if (b?.startsWith('-')) return { type: { base: 'decimal' }, text };
      return {
        type: {
          base: 'decimal',
          ...(n !== undefined && { precision: n }),
          ...(b !== undefined && { scale: Number(b) }),
        },
      };
    }
    case 'timestamptz':
      return n === undefined
        ? { type: { base: 'datetime' }, text: 'timestamp with time zone' }
        : undefined;
    case 'varchar2':
      // In bytes, when it says so.
      return n === undefined || n > 4000
        ? undefined
        : {
            type: { base: 'string', ...sized },
            ...(/byte/.test(given) && { text }),
          };
    case 'nvarchar2':
      return n === undefined
        ? undefined
        : { type: { base: 'string', ...sized }, text };
    case 'char':
    case 'nchar':
      return { type: { base: 'string', length: n ?? 1 }, text };
    case 'clob':
      return { type: { base: 'string' } };
    case 'nclob':
    case 'long':
      return { type: { base: 'string' }, text };
    case 'blob':
      return { type: { base: 'binary' } };
    case 'raw':
      return n === undefined || n > 2000
        ? undefined
        : { type: { base: 'binary', ...sized } };
    case 'binary_double':
      return { type: { base: 'float' } };
    case 'binary_float':
      return { type: { base: 'float' }, text };
    case 'timestamp':
      if (tail.startsWith(' to')) return undefined;
      return {
        type: {
          base: 'datetime',
          ...(n !== undefined && n > 0 && { precision: n }),
        },
        ...((tail !== '' || n === 0) && { text }),
      };
    case 'interval day':
      return tail.startsWith(' to')
        ? { type: { base: 'time' }, text }
        : undefined;
    default:
      return undefined;
  }
}

const DIALECTS: readonly Dialect[] = ['postgresql', 'mysql'];

/** An SQL type and no more: words, numbers in brackets, words. */
const SQL_TYPE =
  /^[a-z][\w]*(?: [a-z][\w]*)*(?: ?\( ?\d+ ?(?:, ?\d+ ?)?\))?(?: [a-z][\w]*)*$/i;
/** Words that say something of the column, not of its type. */
const COLUMN_WORDS =
  /\b(?:not|null|primary|unique|key|references|check|default|comment|constraint|on|as)\b/i;

const SQLITE_COUNTS = /^\s*integer(?:\s+primary\s+key)?\s+autoincrement\s*$/i;

/**
 * An SQL type as the core's import reads it, for the model's DBMSs (both,
 * with none named): the logical type, and the DBMS's own text where the
 * logical type alone would give another type in the DDL.
 */
function sqlType(
  model: ReadonlyModel,
  text: string,
): { type: DataType; types?: Record<string, string> } | undefined {
  const targets = (model.manifest?.data.targets ?? []).map(({ dbms }) => dbms);
  if (targets.includes('sqlite') && SQLITE_COUNTS.test(text)) {
    return {
      type: { base: 'integer' },
      types: { sqlite: 'integer autoincrement' },
    };
  }
  const read = otherType(model, text);
  if (!targets.includes('oracle')) return read;
  const oracle = oracleType(text.trim().replace(/\s+/g, ' ').toLowerCase());
  if (oracle === undefined) return read;
  // Another DBMS of the model has its own reading of a name both have.
  const type = read && targets.length > 1 ? read.type : oracle.type;
  // Only PostgreSQL has a zone in these words, and `local` is Oracle's alone.
  const zoned = /time zone/i.test(text);
  const others = Object.fromEntries(
    Object.entries(read?.types ?? {}).filter(
      ([dbms]) => !zoned || (dbms === 'postgresql' && !/\blocal\b/i.test(text)),
    ),
  );
  const types = {
    ...(targets.length > 1 ? others : undefined),
    ...(oracle.text !== undefined && { oracle: oracle.text }),
  };
  return Object.keys(types).length === 0 ? { type } : { type, types };
}

/** The type for the model's DBMSs but Oracle. */
function otherType(
  model: ReadonlyModel,
  text: string,
): { type: DataType; types?: Record<string, string> } | undefined {
  const given = text.replace(/\s+/g, ' ').toLowerCase();
  const targets = (model.manifest?.data.targets ?? []).map(({ dbms }) => dbms);
  const server = targets.includes('sqlserver')
    ? sqlserverType(given)
    : undefined;
  if (!SQL_TYPE.test(given) || COLUMN_WORDS.test(given)) {
    return server && withServer(server, server.type, {});
  }
  const own = DIALECTS.filter(
    (dialect) => targets.length === 0 || targets.includes(dialect),
  );
  let type: DataType | undefined;
  const types: Record<string, string> = {};
  // Another DBMS's name for a type is taken too, for its logical type only.
  for (const dialect of [
    ...own,
    ...DIALECTS.filter((other) => !own.includes(other)),
  ]) {
    if (type !== undefined && !own.includes(dialect)) break;
    const read = importDdl(`CREATE TABLE t (c ${given})`, dialect, {
      modelId: 'm',
      modelName: 'm',
      subjectAreas: false,
    });
    const column = read.model?.entities[0]?.data.attributes[0];
    if (read.issues.length > 0 || column?.type === undefined) continue;
    type ??= column.type;
    const text = column.physical?.types?.[dialect];
    if (text !== undefined && own.includes(dialect)) types[dialect] = text;
  }
  if (server !== undefined) {
    // Where the logical type is all another DBMS needs, it is for SQL Server too.
    const needed = own.length === 0 || Object.keys(types).length > 0;
    return withServer(
      needed || !type ? server : {},
      type ?? server.type,
      types,
    );
  }
  if (type === undefined) return undefined;
  return Object.keys(types).length === 0 ? { type } : { type, types };
}

const withServer = (
  { text }: { text?: string },
  type: DataType,
  types: Record<string, string>,
): { type: DataType; types?: Record<string, string> } => {
  const all = text === undefined ? types : { ...types, sqlserver: text };
  return Object.keys(all).length === 0 ? { type } : { type, types: all };
};

/**
 * Reads a type cell's text (appendix C.3): blank clears, a domain's name or
 * ID names the domain, a logical type is a base with its arguments, an SQL
 * type is read as the import reads it, and anything else is invalid.
 */
export function parseTypeText(model: ReadonlyModel, text: string): TypeEdit {
  const trimmed = text.trim();
  if (trimmed === '') return { kind: 'clear' };
  const domain = domainFor(model, trimmed);
  if (domain !== undefined) return { kind: 'domain', domain };
  const lower = trimmed.toLowerCase();
  const type = logicalType(lower);
  if (type !== undefined) return { kind: 'type', type };
  // A base with arguments it does not take is a slip, not another DBMS's type.
  if (isBase(TYPE_PATTERN.exec(lower)?.[1] ?? '')) return { kind: 'invalid' };
  const sql = sqlType(model, trimmed);
  return sql === undefined ? { kind: 'invalid' } : { kind: 'type', ...sql };
}

/**
 * The text a type cell opens with: the logical notation (F09 appendix E.1),
 * so that committing it unchanged gives no command.
 */
export const typeEditText = (model: ReadonlyModel, attribute: Attribute) =>
  typeText(model, attribute, 'logical');

/** Types to pick from: what people type, in either way of writing. */
const COMMON_TYPES = [
  'varchar(100)',
  'char(1)',
  'text',
  'int',
  'bigint',
  'decimal(12,2)',
  'boolean',
  'date',
  'datetime',
  'timestamp',
  'json',
  'uuid',
];

/** The type cell's `datalist`: the domain names in dictionary order, once each, then common types. */
export function domainChoices(model: ReadonlyModel): string[] {
  return [
    ...new Set([
      ...domains(model).map((domain) => domain.name),
      ...COMMON_TYPES,
    ]),
  ];
}
