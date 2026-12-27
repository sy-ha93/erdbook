import { ddlDialects } from '../../ddl/dialects/index.js';
import { asciiLower } from '../../ddl/dialects/raw-type.js';
import type {
  AttributeData,
  DataType,
  DefaultValue,
} from '../../model/types.js';
import { literalOnly, unwrapDefault } from '../column.js';
import { isSymbol, keyword, unstorable } from '../cursor.js';
import { isWordPart, type Token } from '../lexer.js';
import type { DdlImportDialect } from '../types.js';
import { joinPieces, piecesOf } from './types.js';

const NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)$/;

/** FR-06's tidy text of a number: no sign of zero, no leading or trailing zeros. */
function tidyNumber(s: string): string {
  let rest = s;
  let negative = false;
  if (rest.startsWith('+') || rest.startsWith('-')) {
    negative = rest.startsWith('-');
    rest = rest.slice(1);
  }
  const dot = rest.indexOf('.');
  const whole = (dot < 0 ? rest : rest.slice(0, dot)).replace(/^0+/, '') || '0';
  const fraction = dot < 0 ? '' : rest.slice(dot + 1).replace(/0+$/, '');
  const body = fraction === '' ? whole : `${whole}.${fraction}`;
  return negative && body !== '0' ? `-${body}` : body;
}

/** FR-06's number reading of `s` for a column of `base`, or `undefined`. */
export function readNumber(
  s: string,
  base: DataType['base'] | undefined,
  dialect: DdlImportDialect,
): number | boolean | undefined {
  if (!NUMBER.test(s)) return undefined;
  let v = Number(s);
  if (tidyNumber(s) !== String(v)) return undefined;
  if (Object.is(v, -0)) v = 0;
  if (Number.isInteger(v) && !Number.isSafeInteger(v)) return undefined;
  switch (base) {
    case 'integer':
      return Number.isInteger(v) ? v : undefined;
    case 'decimal':
    case 'float':
      return v;
    case 'boolean':
      if (dialect !== 'postgresql' && s === '1') return true;
      if (dialect !== 'postgresql' && s === '0') return false;
      return undefined;
    default:
      return undefined;
  }
}

/** The types whose literal default is the text itself (FR-06 row 4). */
const TEXT_BASES: ReadonlySet<DataType['base'] | undefined> = new Set([
  undefined,
  'string',
  'date',
  'time',
  'datetime',
  'uuid',
  'json',
  'binary',
]);

/** MySQL types that take no literal default (FR-06, decision 14). */
const NO_LITERAL = new Set([
  'tinytext',
  'text',
  'mediumtext',
  'longtext',
  'tinyblob',
  'blob',
  'mediumblob',
  'longblob',
  'json',
  'geometry',
  'point',
  'linestring',
  'polygon',
  'multipoint',
  'multilinestring',
  'multipolygon',
  'geometrycollection',
  'geomcollection',
]);

/** Whether the finished mysql raw type starts with a word of `NO_LITERAL`. */
function takesNoLiteral(attribute: AttributeData): boolean {
  const raw = attribute.physical?.types?.mysql;
  if (raw === undefined) return false;
  // D-06 (stage 4 review): the word ends where the lexer's word characters end.
  let end = 0;
  while (end < raw.length && isWordPart(raw.charCodeAt(end))) end += 1;
  return NO_LITERAL.has(asciiLower(raw.slice(0, end)));
}

const expressionOf = (tokens: readonly Token[]): DefaultValue => ({
  expression: joinPieces(piecesOf(tokens)),
});

const DAY = /^\d{4}-\d\d-\d\d$/;
const DAY_AND_TIME = /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/;
const MOMENT =
  /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(?:\.\d{1,9})?(?: [+-]\d\d:\d\d)?$/;
const SPAN = /^0 (\d\d:\d\d:\d\d(?:\.\d{1,9})?)$/;

/** Types whose plain text default Oracle reads in the format of the session. */
const READ_BY_SESSION: ReadonlySet<DataType['base'] | undefined> = new Set([
  'date',
  'time',
  'datetime',
  'binary',
  'uuid',
]);

/** The text of a default that is a literal of the column's own type, as the export writes one. */
function oracleLiteral(
  value: readonly Token[],
  base: DataType['base'] | undefined,
): string | undefined {
  const shape = value
    .map((token) => (token.kind === 'string' ? "'" : asciiLower(token.text)))
    .join(' ');
  const texts = value.flatMap((token) =>
    token.kind === 'string' ? [token.value ?? ''] : [],
  );
  const [text = '', format] = texts;
  switch (base) {
    case 'date':
      if (shape === "date '") return DAY.test(text) ? text : undefined;
      return shape === "to_date ( ' , ' )" &&
        format === 'YYYY-MM-DD HH24:MI:SS' &&
        DAY_AND_TIME.test(text)
        ? text
        : undefined;
    case 'datetime':
      return shape === "timestamp '" && MOMENT.test(text) ? text : undefined;
    case 'time':
      return shape === "interval ' day to second ( 9 )"
        ? SPAN.exec(text)?.[1]
        : undefined;
    case 'string':
      return /^to_clob \( ' \)(?: \| \| to_clob \( ' \))+$/.test(shape)
        ? texts.join('')
        : undefined;
    default:
      return undefined;
  }
}

/** SQLite: whether a column of numbers in the model has a type that keeps texts there. */
function keepsText({ type, physical }: AttributeData): boolean {
  const raw = physical?.types?.sqlite;
  return (
    raw !== undefined &&
    !TEXT_BASES.has(type?.base) &&
    ddlDialects.sqlite.comparableType(raw) === 'text'
  );
}

/** SQLite: the text whose bytes `x'…'` is, as the export writes one. */
function textOfBytes(value: readonly Token[]): string | undefined {
  const hex = /^x'((?:[0-9a-f]{2})+)'$/i.exec(value[0]!.text)?.[1];
  if (value.length !== 1 || hex === undefined) return undefined;
  try {
    const text = decodeURIComponent(hex.replace(/../g, '%$&'));
    return unstorable(text) ? undefined : text;
  } catch {
    return undefined;
  }
}

/** The number text of FR-06 row 3: one number, or `-`/`+` touching one. */
function numberText(value: readonly Token[]): string | undefined {
  const [first, second] = value;
  if (value.length === 1 && first!.kind === 'number') return first!.text;
  if (
    value.length === 2 &&
    (isSymbol(first, '-') || isSymbol(first, '+')) &&
    second!.kind === 'number' &&
    first!.end === second!.start
  ) {
    return first!.text + second!.text;
  }
  return undefined;
}

/**
 * Step 11 of FR-01: the default of `tokens` for `attribute`, whose `type`
 * and `physical.types` are final (FR-06's table, first row that fits).
 * `undefined` is no default.
 */
export function defaultOf(
  tokens: readonly Token[],
  attribute: AttributeData,
  dialect: DdlImportDialect,
): DefaultValue | undefined {
  const postgresql = dialect === 'postgresql';
  const value = unwrapDefault(tokens, dialect);
  const first = value[0]!;
  const word = keyword(first);
  const base = attribute.type?.base;
  if (word === 'null' && literalOnly(value, postgresql)) return undefined;
  if (value.length === 1 && (word === 'true' || word === 'false')) {
    return base === 'boolean' ? word === 'true' : expressionOf(value);
  }
  if (dialect === 'oracle') {
    const literal = oracleLiteral(value, base);
    if (literal !== undefined) return literal;
    if (first.kind === 'string' && READ_BY_SESSION.has(base)) {
      return expressionOf(value);
    }
  }
  // A text there stays a text, where the export writes the bytes of one.
  if (dialect === 'sqlite') {
    if (
      first.kind === 'string' &&
      (base === 'binary' || keepsText(attribute))
    ) {
      return expressionOf(value);
    }
    const bytes = base === 'binary' ? textOfBytes(value) : undefined;
    if (bytes !== undefined) return bytes;
  }
  const number = numberText(value);
  if (number !== undefined) {
    return readNumber(number, base, dialect) ?? expressionOf(value);
  }
  if (first.kind === 'string' && literalOnly(value, postgresql)) {
    if (first.value === undefined) return expressionOf(value);
    if (!postgresql && takesNoLiteral(attribute)) return expressionOf(value);
    if (TEXT_BASES.has(base)) return first.value;
    return readNumber(first.value, base, dialect) ?? expressionOf(value);
  }
  return expressionOf(value);
}
