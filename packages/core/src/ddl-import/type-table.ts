import type { DataType } from '../model/types.js';
import { isWordPart } from './lexer.js';
import type { DdlImportDialect } from './types.js';

/**
 * The "매개변수" column of appendix B: `n` length, `n1` length or 1, `p`
 * precision, `ps` precision and scale, `width` a display width that is
 * dropped, `none` no parameter (`pairs`: mysql `double` takes `(m,d)` and
 * then has no spelling). `p0`: a precision that may be 0, which the logical
 * type cannot say and leaves out.
 */
type Parameters = 'n' | 'n1' | 'p' | 'p0' | 'ps' | 'width' | 'none' | 'pairs';

interface Row {
  base: DataType['base'];
  parameters: Parameters;
  /** The "철자" column without its parameters; none when the row has none. */
  spelling?: string;
}

const row = (
  base: DataType['base'],
  parameters: Parameters,
  spelling?: string,
): Row =>
  spelling === undefined
    ? { base, parameters }
    : { base, parameters, spelling };

const rows = (names: string[], value: Row): [string, Row][] =>
  names.map((name) => [name, value]);

const POSTGRESQL = new Map<string, Row>([
  ...rows(['integer', 'int4', 'int'], row('integer', 'none', 'integer')),
  ...rows(['smallint', 'int2', 'bigint', 'int8'], row('integer', 'none')),
  ...rows(
    ['smallserial', 'serial2', 'serial', 'serial4', 'bigserial', 'serial8'],
    row('integer', 'none'),
  ),
  ...rows(['numeric', 'decimal'], row('decimal', 'ps', 'numeric')),
  ...rows(
    ['double precision', 'float8'],
    row('float', 'none', 'double precision'),
  ),
  ...rows(['float'], row('float', 'p', 'float')),
  ...rows(['real', 'float4'], row('float', 'none')),
  ...rows(['boolean', 'bool'], row('boolean', 'none', 'boolean')),
  ...rows(['character varying', 'varchar'], row('string', 'n', 'varchar')),
  ...rows(['bpchar'], row('string', 'n')),
  ...rows(['character', 'char'], row('string', 'n1')),
  ...rows(['text'], row('string', 'none', 'text')),
  ...rows(['bytea'], row('binary', 'none', 'bytea')),
  ...rows(['date'], row('date', 'none', 'date')),
  ...rows(['time without time zone', 'time'], row('time', 'p', 'time')),
  ...rows(['time with time zone', 'timetz'], row('time', 'p')),
  ...rows(
    ['timestamp without time zone', 'timestamp'],
    row('datetime', 'p', 'timestamp'),
  ),
  ...rows(['timestamp with time zone', 'timestamptz'], row('datetime', 'p')),
  ...rows(['json'], row('json', 'none', 'json')),
  ...rows(['jsonb'], row('json', 'none')),
  ...rows(['uuid'], row('uuid', 'none', 'uuid')),
]);

const MYSQL = new Map<string, Row>([
  ...rows(['int', 'integer'], row('integer', 'width', 'int')),
  ...rows(
    ['tinyint', 'smallint', 'mediumint', 'bigint'],
    row('integer', 'width'),
  ),
  ...rows(['year'], row('integer', 'width')),
  ...rows(
    ['decimal', 'numeric', 'dec', 'fixed'],
    row('decimal', 'ps', 'decimal'),
  ),
  ...rows(
    ['double precision', 'double', 'real'],
    row('float', 'pairs', 'double'),
  ),
  ...rows(['float'], row('float', 'p', 'float')),
  ...rows(['boolean', 'bool'], row('boolean', 'none', 'tinyint(1)')),
  ...rows(['varchar'], row('string', 'n', 'varchar')),
  ...rows(['char'], row('string', 'n1')),
  ...rows(['tinytext', 'text', 'mediumtext'], row('string', 'none')),
  ...rows(['longtext'], row('string', 'none', 'longtext')),
  ...rows(['varbinary'], row('binary', 'n', 'varbinary')),
  ...rows(['binary'], row('binary', 'n1')),
  ...rows(['tinyblob', 'blob', 'mediumblob'], row('binary', 'none')),
  ...rows(['longblob'], row('binary', 'none', 'longblob')),
  ...rows(['date'], row('date', 'none', 'date')),
  ...rows(['time'], row('time', 'p', 'time')),
  ...rows(['datetime'], row('datetime', 'p', 'datetime')),
  ...rows(['timestamp'], row('datetime', 'p')),
  ...rows(['json'], row('json', 'none', 'json')),
]);

const SQLSERVER = new Map<string, Row>([
  ...rows(['int', 'integer'], row('integer', 'none', 'int')),
  ...rows(['bigint', 'smallint', 'tinyint'], row('integer', 'none')),
  ...rows(['decimal', 'dec'], row('decimal', 'ps', 'decimal')),
  // A type of its own: a reference between the two is refused.
  ...rows(['numeric'], row('decimal', 'ps')),
  ...rows(['money', 'smallmoney'], row('decimal', 'none')),
  ...rows(['float', 'double precision'], row('float', 'p', 'float')),
  ...rows(['real'], row('float', 'none')),
  ...rows(['bit'], row('boolean', 'none', 'bit')),
  ...rows(
    ['nvarchar', 'national character varying', 'national char varying'],
    row('string', 'n1', 'nvarchar'),
  ),
  ...rows(
    [
      'nvarchar(max)',
      'national character varying(max)',
      'national char varying(max)',
    ],
    row('string', 'none', 'nvarchar(max)'),
  ),
  ...rows(
    [
      'varchar',
      'character varying',
      'char varying',
      'nchar',
      'national character',
      'national char',
      'char',
      'character',
    ],
    row('string', 'n1'),
  ),
  ...rows(
    [
      'varchar(max)',
      'character varying(max)',
      'char varying(max)',
      'text',
      'ntext',
      'national text',
      'xml',
    ],
    row('string', 'none'),
  ),
  ...rows(['varbinary', 'binary varying'], row('binary', 'n1', 'varbinary')),
  ...rows(
    ['varbinary(max)', 'binary varying(max)'],
    row('binary', 'none', 'varbinary(max)'),
  ),
  ...rows(['binary'], row('binary', 'n1')),
  ...rows(['image', 'rowversion', 'timestamp'], row('binary', 'none')),
  ...rows(['date'], row('date', 'none', 'date')),
  ...rows(['time'], row('time', 'p0', 'time')),
  ...rows(['datetime2'], row('datetime', 'p0', 'datetime2')),
  ...rows(['datetimeoffset'], row('datetime', 'p0')),
  ...rows(['datetime', 'smalldatetime'], row('datetime', 'none')),
  ...rows(['json'], row('json', 'none')),
  ...rows(['uniqueidentifier'], row('uuid', 'none', 'uniqueidentifier')),
]);

/** SQL Server's types with no logical one. */
const SQLSERVER_OTHERS: ReadonlySet<string> = new Set([
  'geography',
  'geometry',
  'hierarchyid',
  'sql_variant',
  'sysname',
  'vector',
]);

const ORACLE = new Map<string, Row>([
  ...rows(['number'], row('decimal', 'ps')),
  // With no precision these are whole numbers.
  ...rows(['decimal', 'dec', 'numeric'], row('integer', 'none')),
  ...rows(
    ['number(*,0)', 'integer', 'int', 'smallint'],
    row('integer', 'none'),
  ),
  ...rows(['binary_double'], row('float', 'none', 'binary_double')),
  ...rows(['float'], row('float', 'p', 'float')),
  ...rows(['binary_float', 'real', 'double precision'], row('float', 'none')),
  ...rows(
    [
      'char',
      'character',
      'nchar',
      'national char',
      'national character',
      'varchar',
      'varchar2',
      'character varying',
      'char varying',
      'nvarchar2',
      'nchar varying',
      'national char varying',
      'national character varying',
    ],
    row('string', 'n1'),
  ),
  ...rows(['clob'], row('string', 'none', 'clob')),
  ...rows(['nclob', 'long', 'xmltype'], row('string', 'none')),
  ...rows(['raw'], row('binary', 'n', 'raw')),
  ...rows(['blob'], row('binary', 'none', 'blob')),
  ...rows(['long raw', 'bfile'], row('binary', 'none')),
  ...rows(['date'], row('date', 'none', 'date')),
  ...rows(['timestamp'], row('datetime', 'p0', 'timestamp')),
  ...rows(
    ['interval day(1) to second'],
    row('time', 'p0', 'interval day(1) to second'),
  ),
  ...rows(['json'], row('json', 'none')),
  ...rows(['boolean', 'bool'], row('boolean', 'none')),
]);

const SQLITE = new Map<string, Row>([
  ...rows(['integer'], row('integer', 'width', 'integer')),
  ...rows(
    [
      'int',
      'tinyint',
      'smallint',
      'mediumint',
      'bigint',
      'unsigned big int',
      'int2',
      'int4',
      'int8',
      'int64',
      'long',
    ],
    row('integer', 'width'),
  ),
  ...rows(['decimal'], row('decimal', 'ps', 'decimal')),
  ...rows(['numeric', 'number', 'dec', 'money'], row('decimal', 'ps')),
  ...rows(['real'], row('float', 'none', 'real')),
  ...rows(['double precision', 'double', 'float'], row('float', 'pairs')),
  ...rows(['boolean'], row('boolean', 'none', 'boolean')),
  ...rows(['bool', 'bit'], row('boolean', 'none')),
  ...rows(['varchar'], row('string', 'n', 'varchar')),
  ...rows(['text'], row('string', 'none', 'text')),
  ...rows(
    [
      'char',
      'character',
      'varying character',
      'character varying',
      'varchar2',
      'nvarchar',
      'nvarchar2',
      'nchar',
      'native character',
      'string',
      'tinytext',
      'mediumtext',
      'longtext',
      'ntext',
      'clob',
      'long varchar',
      'long char',
      'long character',
      'long nvarchar',
      'long text',
    ],
    row('string', 'n'),
  ),
  ...rows(['blob'], row('binary', 'none', 'blob')),
  ...rows(
    ['tinyblob', 'mediumblob', 'longblob', 'binary', 'varbinary', 'bytea'],
    row('binary', 'n'),
  ),
  ...rows(['date'], row('date', 'none', 'date')),
  ...rows(['time'], row('time', 'p0', 'time')),
  ...rows(['datetime'], row('datetime', 'p0', 'datetime')),
  ...rows(['timestamp', 'timestamptz'], row('datetime', 'p0')),
  ...rows(['json', 'jsonb'], row('json', 'none')),
  ...rows(['uuid', 'guid', 'uniqueidentifier'], row('uuid', 'none')),
]);

const ORACLE_TEXT =
  /^(varchar2?|char|character|character varying|char varying|varchar)\((\d+)(?: (char|byte))?\)/;
const ORACLE_NUMBER =
  /^(?:number|decimal|dec|numeric)\((\d+)(?:,(\d+))?\)(?= |$)/;

/** Oracle's rows with a unit of the length, and those the spelling of a number needs. */
function oracleTypeOf(
  normalized: string,
): { type: DataType; spelling: string } | undefined {
  const text = ORACLE_TEXT.exec(normalized);
  if (text) {
    const [whole, name = '', given, unit] = text;
    const length = Number(given);
    if (length < 1 || !Number.isSafeInteger(length)) return undefined;
    // In characters, as the export writes it; without the word, in bytes.
    const same =
      unit === 'char' &&
      whole === normalized &&
      name !== 'char' &&
      name !== 'character';
    return {
      type: { base: 'string', length },
      spelling: same ? `varchar2(${length} char)` : normalized,
    };
  }
  const number = ORACLE_NUMBER.exec(normalized);
  if (!number) return undefined;
  const precision = Number(number[1]);
  const scale = Number(number[2] ?? 0);
  const rest = normalized.slice(number[0].length);
  if (precision < 1 || !Number.isSafeInteger(precision)) return undefined;
  if (scale !== 0) {
    return {
      type: { base: 'decimal', precision, scale },
      spelling: `number(${precision},${scale})${rest}`,
    };
  }
  return {
    // What the logical integer is written as.
    type:
      precision === 10 ? { base: 'integer' } : { base: 'decimal', precision },
    spelling: `number(${precision})${rest}`,
  };
}

/** Whether `name` (lower case) is a type of the server itself, not one a script makes. */
export const isBuiltInType = (name: string, dialect: 'sqlserver'): boolean =>
  TABLES[dialect].has(name) || SQLSERVER_OTHERS.has(name);

const TABLES: Readonly<Record<DdlImportDialect, ReadonlyMap<string, Row>>> = {
  postgresql: POSTGRESQL,
  mysql: MYSQL,
  sqlserver: SQLSERVER,
  oracle: ORACLE,
  sqlite: SQLITE,
};

/** The names of each table, longest first: the first that fits is the longest (appendix B.2). */
const NAMES: Readonly<Record<DdlImportDialect, readonly string[]>> = {
  postgresql: [...POSTGRESQL.keys()].sort((a, b) => b.length - a.length),
  mysql: [...MYSQL.keys()].sort((a, b) => b.length - a.length),
  sqlserver: [...SQLSERVER.keys()].sort((a, b) => b.length - a.length),
  oracle: [...ORACLE.keys()].sort((a, b) => b.length - a.length),
  sqlite: [...SQLITE.keys()].sort((a, b) => b.length - a.length),
};

/** Whether `text` has `word` at `at`, not followed by a word character of the lexer (D-06). */
const wordAt = (text: string, at: number, word: string): boolean =>
  text.startsWith(word, at) &&
  (at + word.length === text.length ||
    !isWordPart(text.charCodeAt(at + word.length)));

/**
 * D-06 (stage 3 review): an array when the token after the type name (and
 * its parameters) is `[` or the word `array`, with or without a space.
 */
const isArray = (rest: string): boolean => {
  const from = rest.startsWith(' ') ? 1 : 0;
  return rest.startsWith('[', from) || wordAt(rest, from, 'array');
};

const PARAMETERS = /^\((\d+)(?:,(\d+))?\)/;

const ZONES = [' with time zone', ' without time zone'] as const;

/**
 * The logical type and the spelling of a normalized type text (appendix B,
 * 2 to 5). The spelling is only compared, never written.
 */
export function logicalTypeOf(
  normalized: string,
  dialect: DdlImportDialect,
): { type?: DataType; spelling: string } {
  if (dialect === 'mysql' && normalized === 'tinyint(1)') {
    return { type: { base: 'boolean' }, spelling: 'tinyint(1)' };
  }
  if (dialect === 'oracle') {
    if (normalized === 'number') {
      return { type: { base: 'decimal' }, spelling: 'number' };
    }
    const found = oracleTypeOf(normalized);
    if (found) return found;
  }
  const name = NAMES[dialect].find((candidate) =>
    wordAt(normalized, 0, candidate),
  );
  if (name === undefined) return { spelling: normalized };
  let found = TABLES[dialect].get(name)!;
  let at = name.length;
  const match = PARAMETERS.exec(normalized.slice(at));
  const numbers: string[] = [];
  let parameters = '';
  if (match) {
    parameters = match[0];
    numbers.push(match[1]!);
    if (match[2] !== undefined) numbers.push(match[2]);
    at += parameters.length;
  }
  if (dialect === 'postgresql' && (name === 'timestamp' || name === 'time')) {
    for (const zone of ZONES) {
      if (wordAt(normalized, at, zone)) {
        found = TABLES.postgresql.get(`${name}${zone}`)!;
        at += zone.length;
        break;
      }
    }
  }
  const rest = normalized.slice(at);
  const type = typeOf(found, numbers);
  // D-06 (fix recheck): mysql has no arrays.
  if (type === undefined || (dialect === 'postgresql' && isArray(rest))) {
    return { spelling: normalized };
  }
  if (found.parameters === 'pairs' && numbers.length > 0) {
    return { type, spelling: normalized };
  }
  const spelling =
    rest === '' && found.spelling !== undefined
      ? found.spelling + (found.parameters === 'width' ? '' : parameters)
      : normalized;
  return { type, spelling };
}

/** Row 4 of appendix B: the logical type, or none when the parameters do not fit the row. */
function typeOf(found: Row, numbers: readonly string[]): DataType | undefined {
  const values = numbers.map(Number);
  if (!values.every(Number.isSafeInteger)) return undefined;
  const [first, second] = values;
  const type: DataType = { base: found.base };
  switch (found.parameters) {
    case 'none':
      return values.length === 0 ? type : undefined;
    case 'pairs':
      return values.length === 0 || values.length === 2 ? type : undefined;
    case 'width':
      return values.length <= 1 ? type : undefined;
    case 'n':
    case 'n1': {
      if (values.length > 1) return undefined;
      const length = first ?? (found.parameters === 'n1' ? 1 : undefined);
      if (length === undefined) return type;
      return length < 1 ? undefined : { ...type, length };
    }
    case 'p':
      if (values.length > 1) return undefined;
      if (first === undefined) return type;
      return first < 1 ? undefined : { ...type, precision: first };
    case 'p0':
      if (values.length > 1) return undefined;
      return first === undefined || first === 0
        ? type
        : { ...type, precision: first };
    case 'ps':
      if (first === undefined) return type;
      if (first < 1) return undefined;
      return second === undefined
        ? { ...type, precision: first }
        : { ...type, precision: first, scale: second };
  }
}
