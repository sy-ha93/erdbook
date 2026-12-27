import { ddlDialects, importDdl, type ReadonlyModel } from '@erdmaker/core';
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
/** The logical base of SQL Server's types; those left out are read as another DBMS's. */
const SQLSERVER_BASES: Readonly<Record<string, Base>> = {
  char: 'string',
  varchar: 'string',
  nchar: 'string',
  nvarchar: 'string',
  text: 'string',
  ntext: 'string',
  xml: 'string',
  int: 'integer',
  bigint: 'integer',
  smallint: 'integer',
  tinyint: 'integer',
  numeric: 'decimal',
  decimal: 'decimal',
  money: 'decimal',
  smallmoney: 'decimal',
  real: 'float',
  float: 'float',
  bit: 'boolean',
  datetime2: 'datetime',
  smalldatetime: 'datetime',
  datetimeoffset: 'datetime',
  binary: 'binary',
  varbinary: 'binary',
  image: 'binary',
  rowversion: 'binary',
  uniqueidentifier: 'uuid',
};

/** A SQL Server type (the import does not read its DDL yet), and its text where the logical type gives another. */
function sqlserverType(
  given: string,
): { type: DataType; text?: string } | undefined {
  const match = SQLSERVER_TYPE.exec(given);
  const base = SQLSERVER_BASES[match?.[1] ?? ''];
  if (match === null || base === undefined) return undefined;
  const [, , first, second] = match;
  const type =
    first === undefined || first === 'max'
      ? { base }
      : logicalType(
          `${base}(${first}${second === undefined ? '' : `,${second}`})`,
        );
  if (type === undefined) return undefined;
  const made = ddlDialects.sqlserver.mapType(type);
  return 'text' in made && made.text === given
    ? { type }
    : { type, text: given };
}

const DIALECTS: readonly Dialect[] = ['postgresql', 'mysql'];

/** An SQL type and no more: words, numbers in brackets, words. */
const SQL_TYPE =
  /^[a-z][\w]*(?: [a-z][\w]*)*(?: ?\( ?\d+ ?(?:, ?\d+ ?)?\))?(?: [a-z][\w]*)*$/i;
/** Words that say something of the column, not of its type. */
const COLUMN_WORDS =
  /\b(?:not|null|primary|unique|key|references|check|default|comment|constraint|on|as)\b/i;

/**
 * An SQL type as the core's import reads it, for the model's DBMSs (both,
 * with none named): the logical type, and the DBMS's own text where the
 * logical type alone would give another type in the DDL.
 */
function sqlType(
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
