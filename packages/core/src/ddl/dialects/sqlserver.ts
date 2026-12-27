import type { DataType, ReferentialAction } from '../../model/types.js';
import type {
  DdlColumn,
  DdlDialect,
  DdlForeignKey,
  DdlNameKind,
  DdlTable,
  DdlTypeMapping,
} from '../types.js';
import { keysIn } from './keys-in.js';
import { asciiLower, asWritten, trimSpaces, untouchable } from './raw-type.js';

/** The words of a type that makes its own values. */
const IDENTITY_WORDS = ['identity'];

/** The schema of a table that names none: what `sp_addextendedproperty` needs, written on the table too. */
const DEFAULT_SCHEMA = 'dbo';

const quote = (name: string): string => `[${name.replaceAll(']', ']]')}]`;

const qualified = (table: { schema?: string; name: string }): string =>
  `${quote(table.schema ?? DEFAULT_SCHEMA)}.${quote(table.name)}`;

const over = (reason: string): DdlTypeMapping => ({ unsupported: reason });

function mapType(type: DataType): DdlTypeMapping {
  const { length, precision, scale } = type;
  switch (type.base) {
    case 'string':
      if (length === undefined)
        return { text: 'nvarchar(max)', keyable: false };
      return length > 4000
        ? {
            text: 'nvarchar(max)',
            keyable: false,
            note: `nvarchar has a length of 4000 at most; length ${length} is not enforced`,
          }
        : { text: `nvarchar(${length})` };
    case 'integer':
      return { text: 'int' };
    case 'decimal':
      if (precision === undefined) {
        return scale === undefined
          ? {
              text: 'decimal',
              note: 'decimal without a precision is decimal(18,0) in sqlserver',
            }
          : over('a scale needs a precision');
      }
      if (precision > 38) return over('precision is over 38');
      if (scale === undefined) return { text: `decimal(${precision})` };
      if (scale > precision) return over('scale is over the precision');
      return { text: `decimal(${precision},${scale})` };
    case 'float':
      if (precision === undefined) return { text: 'float' };
      return precision > 53
        ? over('precision is over 53')
        : { text: `float(${precision})` };
    case 'boolean':
      return { text: 'bit' };
    case 'date':
      return { text: 'date' };
    case 'time':
      if (precision === undefined) return { text: 'time' };
      return precision > 7
        ? over('precision is over 7')
        : { text: `time(${precision})` };
    case 'datetime':
      if (precision === undefined) return { text: 'datetime2' };
      return precision > 7
        ? over('precision is over 7')
        : { text: `datetime2(${precision})` };
    case 'binary':
      if (length === undefined) {
        return { text: 'varbinary(max)', keyable: false };
      }
      return length > 8000
        ? {
            text: 'varbinary(max)',
            keyable: false,
            note: `varbinary has a length of 8000 at most; length ${length} is not enforced`,
          }
        : { text: `varbinary(${length})` };
    case 'json':
      return { text: 'nvarchar(max)', keyable: false };
    case 'uuid':
      return { text: 'uniqueidentifier' };
  }
}

/** `IDENTITY`, its seed and step, and `NOT FOR REPLICATION`, after a type. */
const IDENTITY =
  /(?:[ \t\n\r\f\v]+|(?<=\)))identity(?:\s*\(\s*[-+]?\d+\s*,\s*[-+]?\d+\s*\))?(?:\s+not\s+for\s+replication)?(?=\s|$)/i;

/** The type of a column that takes the values of one of the type `text`. */
function foreignKeyType(text: string): { text: string; identity?: true } {
  if (untouchable(text)) return asWritten(text, IDENTITY_WORDS);
  const name = asciiLower(trimSpaces(text));
  // The server writes a rowversion itself, and takes no other type for a reference to one.
  if (name === 'rowversion' || name === 'timestamp') {
    return { text, identity: true };
  }
  // One column of a table may be the ROWGUIDCOL, so the copy is not it.
  const rest = trimSpaces(
    text.replace(IDENTITY, '').replace(/\s+rowguidcol(?=\s|$)/i, ''),
  );
  return rest !== trimSpaces(text) && rest !== ''
    ? { text: rest }
    : asWritten(text, IDENTITY_WORDS);
}

/**
 * A text literal: `N'…'` with `'` doubled. T-SQL takes a backslash and the
 * line break after it out of a literal, so such a break is written twice
 * after two backslashes; before a lone CR it takes out the backslash only.
 */
const literal = (text: string): string =>
  `N'${text
    .replaceAll("'", "''")
    .replace(/\\(\r\n|\n|\r)/g, (_, line: string) =>
      line === '\r' ? '\\\\\r' : `\\\\${line}${line}`,
    )}'`;

/**
 * A text default. The server keeps its words and reads them again for each
 * row, so what `literal` writes twice would be taken out twice: the text is
 * parted between the backslash and the break instead. The cast keeps the
 * joined text from being cut at 4,000 characters.
 */
const textDefault = (text: string): string => {
  const parts = text.split(/(?<=\\)(?=[\r\n])/);
  return parts.length === 1
    ? literal(text)
    : `(CAST(${literal(parts[0]!)} AS nvarchar(max)) + ${parts.slice(1).map(literal).join(' + ')})`;
};

/** The UTF-8 bytes of `text` as `0x…`: a text is not converted to a binary type by itself. */
function binaryLiteral(text: string): string {
  let out = '0x';
  for (const one of text) {
    const code = one.codePointAt(0)!;
    const bytes =
      code < 0x80
        ? [code]
        : code < 0x800
          ? [0xc0 | (code >> 6), 0x80 | (code & 63)]
          : code < 0x10000
            ? [
                0xe0 | (code >> 12),
                0x80 | ((code >> 6) & 63),
                0x80 | (code & 63),
              ]
            : [
                0xf0 | (code >> 18),
                0x80 | ((code >> 12) & 63),
                0x80 | ((code >> 6) & 63),
                0x80 | (code & 63),
              ];
    for (const byte of bytes) {
      out += byte.toString(16).toUpperCase().padStart(2, '0');
    }
  }
  return out;
}

const list = (names: readonly string[]): string => names.map(quote).join(', ');

const isBinary = (column: DdlColumn): boolean =>
  column.mapped === undefined
    ? /^\s*(?:(?:var)?binary|image)\b/i.test(column.type)
    : column.mapped.base === 'binary';

/** What follows `DEFAULT`. */
function defaultText(column: DdlColumn): string {
  const value = column.default!;
  switch (value.kind) {
    case 'string':
      return isBinary(column)
        ? binaryLiteral(value.value)
        : textDefault(value.value);
    case 'boolean':
      return value.value ? '1' : '0';
    case 'number':
      return value.text;
    default:
      return `(${value.text})`;
  }
}

/**
 * A column as `CREATE TABLE` and `ADD` have it. `NULL` is written: without
 * it the session's settings decide. Not after a raw type that says it
 * itself, or that makes its own values and so takes no NULL.
 */
function columnLine(column: DdlColumn): string {
  let line = `${quote(column.name)} ${column.type}`;
  // A computed column takes NOT NULL when it is stored, never NULL or a default.
  if (/^\s*as\b/i.test(column.type)) {
    return column.notNull && /\bpersisted\s*$/i.test(column.type)
      ? `${line} NOT NULL`
      : line;
  }
  if (column.notNull) line += ' NOT NULL';
  else if (
    column.mapped !== undefined ||
    !/\b(?:null|identity)\b/i.test(column.type)
  ) {
    line += ' NULL';
  }
  if (column.default !== undefined) line += ` DEFAULT ${defaultText(column)}`;
  return line;
}

type Inside = { kind: 'COLUMN' | 'INDEX'; name: string };

/** The call that adds, changes or drops the comment of a table, or of a column or index of it, as SSMS shows it. */
const property = (
  what: 'add' | 'update' | 'drop',
  table: { schema?: string; name: string },
  comment: string,
  inside?: Inside,
): string =>
  `EXEC sys.sp_${what}extendedproperty N'MS_Description', ${what === 'drop' ? '' : `${literal(comment)}, `}N'SCHEMA', ${literal(table.schema ?? DEFAULT_SCHEMA)}, N'TABLE', ${literal(table.name)}${inside === undefined ? '' : `, N'${inside.kind}', ${literal(inside.name)}`}`;

const describe = (table: DdlTable, comment: string, inside?: Inside): string =>
  property('add', table, comment, inside);

function createTable(table: DdlTable): string[] {
  const name = qualified(table);
  const lines: string[] = [];
  for (const column of table.columns) lines.push(`  ${columnLine(column)}`);
  if (table.primaryKey !== undefined) {
    lines.push(
      `  CONSTRAINT ${quote(table.primaryKey.name)} PRIMARY KEY (${list(table.primaryKey.columns)})`,
    );
  }
  for (const key of table.uniqueKeys) {
    lines.push(`  CONSTRAINT ${quote(key.name)} UNIQUE (${list(key.columns)})`);
  }
  const statements = [`CREATE TABLE ${name} (\n${lines.join(',\n')}\n)`];
  for (const index of table.indexes) {
    statements.push(
      `CREATE INDEX ${quote(index.name)} ON ${name} (${list(index.columns)})`,
    );
  }
  if (table.comment !== '') statements.push(describe(table, table.comment));
  for (const { name, comment } of table.columns) {
    if (comment !== '') {
      statements.push(describe(table, comment, { kind: 'COLUMN', name }));
    }
  }
  for (const { name, comment } of keysIn(table)) {
    if (comment !== undefined) {
      statements.push(describe(table, comment, { kind: 'INDEX', name }));
    }
  }
  return statements;
}

function addForeignKey(foreignKey: DdlForeignKey): string[] {
  const lines = [
    `ALTER TABLE ${qualified(foreignKey.table)}`,
    `  ADD CONSTRAINT ${quote(foreignKey.name)} FOREIGN KEY (${list(foreignKey.columns)})`,
    `  REFERENCES ${qualified(foreignKey.references)} (${list(foreignKey.referencedColumns)})`,
  ];
  if (foreignKey.onDelete !== undefined) {
    lines.push(`  ON DELETE ${foreignKey.onDelete}`);
  }
  if (foreignKey.onUpdate !== undefined) {
    lines.push(`  ON UPDATE ${foreignKey.onUpdate}`);
  }
  return [lines.join('\n')];
}

/** SQL Server has no `RESTRICT`; its `NO ACTION` refuses at the end of the statement. */
const ACTIONS: Readonly<Record<ReferentialAction, string>> = {
  cascade: 'CASCADE',
  restrict: 'NO ACTION',
  'set-null': 'SET NULL',
  'set-default': 'SET DEFAULT',
  none: 'NO ACTION',
};

function identifierProblem(
  name: string,
  kind: 'schema' | 'column' | DdlNameKind,
): string | undefined {
  // The limit counts UTF-16 units, and `identifierLimit` code points.
  if (name.length > 128 && [...name].length <= 128) {
    return 'is over 128 UTF-16 units long';
  }
  if (kind === 'schema' && /^(?:sys|information_schema)$/i.test(name)) {
    return 'is a schema of the server itself';
  }
  if (name.startsWith('#')) {
    if (kind === 'table') return 'starts with #, the mark of a temporary table';
    if (kind !== 'schema' && kind !== 'column' && kind !== 'index') {
      return 'starts with #, which no constraint name may';
    }
  }
  return undefined;
}

/**
 * The name as the usual collations (`…_CI_AS`) compare it: no case, no
 * width and kana kind, composed, spaces at the end left out.
 */
const nameKey = (name: string): string =>
  name
    .normalize('NFKC')
    .replace(/[\u30a1-\u30f6]/g, (one) =>
      String.fromCharCode(one.charCodeAt(0) - 0x60),
    )
    .toLowerCase()
    .replaceAll('ß', 'ss')
    .replaceAll('æ', 'ae')
    .replaceAll('ς', 'σ')
    // Every character outside the first plane has the same weight, none.
    .replace(/[\u{10000}-\u{10ffff}]/gu, '\u{10000}')
    .replace(/ +$/, '');

/** The words `ALTER` shares with `CREATE` (`ddl-alter/`). */
export const sqlserverWords = {
  defaultSchema: DEFAULT_SCHEMA,
  quote,
  qualified,
  literal,
  list,
  defaultText,
  columnLine,
  property,
};

/** The built-in SQL Server 2022 dialect (`docs/specs/ddl-sqlserver.md`). */
export const sqlserver: DdlDialect = {
  id: 'sqlserver',
  identifierLimit: { max: 128, unit: 'characters' },
  // 7,500 bytes of UTF-16.
  commentLimit: { table: 3750, column: 3750, key: 3750, unit: 'utf16' },
  nameGroups: [
    {
      within: 'schema',
      kinds: ['table', 'primaryKey', 'uniqueKey', 'foreignKey'],
    },
    { within: 'table', kinds: ['primaryKey', 'uniqueKey', 'index'] },
  ],
  defaultSchema: DEFAULT_SCHEMA,
  singleCascadePath: true,
  singleNullInUnique: true,
  setDefaultNeedsDefault: true,
  nameKey,
  identifierProblem,
  mapType,
  foreignKeyType,
  comparableType: (text) => foreignKeyType(text).text,
  referentialAction: (action) => ({ text: ACTIONS[action] }),
  createTable,
  addForeignKey,
};
