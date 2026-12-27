import type { DataType } from '../../model/types.js';
import type {
  DdlColumn,
  DdlDialect,
  DdlForeignKey,
  DdlTable,
  DdlTypeMapping,
} from '../types.js';
import { asWritten, trimSpaces, untouchable } from './raw-type.js';
import { utf8Hex } from './utf8-hex.js';

/** Oracle of 12.2 on: what 19c has too, not the types new in 23 (`docs/specs/ddl-oracle.md`). */

const quote = (name: string): string => `"${name}"`;
const qualified = (table: { schema?: string; name: string }): string =>
  table.schema === undefined
    ? quote(table.name)
    : `${quote(table.schema)}.${quote(table.name)}`;
const list = (names: readonly string[]): string => names.map(quote).join(', ');
const literal = (text: string): string => `'${text.replaceAll("'", "''")}'`;

const over = (reason: string): DdlTypeMapping => ({ unsupported: reason });

function mapType(type: DataType): DdlTypeMapping {
  const { length, precision, scale } = type;
  switch (type.base) {
    case 'string':
      if (length === undefined) return { text: 'clob', keyable: false };
      if (length > 4000) {
        return {
          text: 'clob',
          keyable: false,
          note: `varchar2 has a length of 4000 at most; length ${length} is not enforced`,
        };
      }
      // The limit is in bytes too: a Korean letter takes three.
      return length > 1333
        ? {
            text: `varchar2(${length} char)`,
            note: `varchar2 holds 4000 bytes at most: ${length} characters of three bytes each do not fit`,
          }
        : { text: `varchar2(${length} char)` };
    case 'integer':
      return { text: 'number(10)' };
    case 'decimal':
      if (precision === undefined) {
        return scale === undefined
          ? { text: 'number' }
          : over('a scale needs a precision');
      }
      if (precision > 38) return over('precision is over 38');
      if (scale === undefined) return { text: `number(${precision})` };
      if (scale > 127) return over('scale is over 127');
      return { text: `number(${precision},${scale})` };
    case 'float':
      if (precision === undefined) return { text: 'binary_double' };
      return precision > 126
        ? over('precision is over 126')
        : { text: `float(${precision})` };
    case 'boolean':
      return { text: 'number(1)' };
    case 'date':
      return { text: 'date' };
    case 'time':
      return precision !== undefined && precision > 9
        ? over('precision is over 9')
        : {
            // With day(0) its TO_CHAR fails (ORA-01877).
            text: `interval day(1) to second(${precision ?? 6})`,
            note: 'oracle has no type for a time of day; an interval holds it',
          };
    case 'datetime':
      if (precision === undefined) return { text: 'timestamp' };
      return precision > 9
        ? over('precision is over 9')
        : { text: `timestamp(${precision})` };
    case 'binary':
      if (length === undefined) return { text: 'blob', keyable: false };
      return length > 2000
        ? {
            text: 'blob',
            keyable: false,
            note: `raw has a length of 2000 at most; length ${length} is not enforced`,
          }
        : { text: `raw(${length})` };
    case 'json':
      return { text: 'clob', keyable: false };
    case 'uuid':
      return { text: 'raw(16)' };
  }
}

const IDENTITY =
  /\s*\bgenerated\s+(?:always|by\s+default(?:\s+on\s+null)?)\s+as\s+identity\b(?:\s*\([^()]*\))?/i;

/** The type of a column that takes the values of one of the type `text`. */
function foreignKeyType(text: string): { text: string; identity?: true } {
  if (untouchable(text)) return asWritten(text, ['identity']);
  const rest = trimSpaces(text.replace(IDENTITY, ''));
  return rest !== trimSpaces(text) && rest !== ''
    ? { text: rest }
    : asWritten(text, ['identity']);
}

const DAY = String.raw`\d{4}-\d\d-\d\d`;
const CLOCK = String.raw`\d\d:\d\d(?::\d\d(?:\.\d{1,9})?)?`;
const MOMENT = new RegExp(`^(${DAY})(?:[ T](${CLOCK}))?$`);
const TIME = new RegExp(`^${CLOCK}$`);
const seconds = (clock: string): string =>
  clock.length === 5 ? `${clock}:00` : clock;

type Kind = 'date' | 'datetime' | 'time' | 'binary' | 'uuid' | 'clob' | 'other';

function kindOf({ type, mapped }: DdlColumn): Kind {
  const low = type.trim().toLowerCase();
  if (/^n?clob\b/.test(low)) return 'clob';
  if (mapped === undefined) {
    if (/^date\b/.test(low)) return 'date';
    if (/^timestamp\b/.test(low)) return 'datetime';
    if (/^interval\s+day\b/.test(low)) return 'time';
    return /^(?:long\s+)?raw\b|^blob\b/.test(low) ? 'binary' : 'other';
  }
  switch (mapped.base) {
    case 'date':
    case 'datetime':
    case 'time':
    case 'binary':
    case 'uuid':
      return mapped.base;
    default:
      return 'other';
  }
}

/**
 * A text default. A date is written as one: a plain text is read in the
 * format of the session, which differs from one client to another.
 */
function textDefault(column: DdlColumn, text: string): string {
  const [whole, day, clock] = MOMENT.exec(text) ?? [];
  switch (kindOf(column)) {
    case 'date':
      if (whole === undefined) break;
      return clock === undefined
        ? `DATE '${day!}'`
        : `TO_DATE('${day!} ${seconds(clock).slice(0, 8)}', 'YYYY-MM-DD HH24:MI:SS')`;
    case 'datetime':
      if (whole === undefined) break;
      return `TIMESTAMP '${day!} ${seconds(clock ?? '00:00')}'`;
    case 'time':
      if (!TIME.test(text)) break;
      return `INTERVAL '0 ${seconds(text)}' DAY TO SECOND`;
    case 'uuid':
      if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(text)) break;
      return `HEXTORAW('${text.replaceAll('-', '').toUpperCase()}')`;
    case 'binary': {
      const bytes = `HEXTORAW('${utf8Hex(text)}')`;
      return /^\s*blob\b/i.test(column.type) ? `TO_BLOB(${bytes})` : bytes;
    }
    case 'clob': {
      // One literal holds 4000 bytes.
      const letters = [...text];
      if (letters.length <= 1000) break;
      const parts: string[] = [];
      for (let at = 0; at < letters.length; at += 1000) {
        parts.push(
          `TO_CLOB(${literal(letters.slice(at, at + 1000).join(''))})`,
        );
      }
      return parts.join(' || ');
    }
  }
  return literal(text);
}

function defaultText(column: DdlColumn): string {
  const value = column.default!;
  switch (value.kind) {
    case 'string':
      return textDefault(column, value.value);
    case 'boolean':
      return value.value ? '1' : '0';
    case 'number':
      return value.text;
    default:
      return `(${value.text})`;
  }
}

/** The default comes before `NOT NULL`. */
const columnLine = (column: DdlColumn): string =>
  `${quote(column.name)} ${column.type}` +
  (column.default === undefined ? '' : ` DEFAULT ${defaultText(column)}`) +
  (column.notNull && !/\bnot\s+null\s*$/i.test(column.type) ? ' NOT NULL' : '');

function createTable(table: DdlTable): string[] {
  const name = qualified(table);
  const lines = table.columns.map((column) => `  ${columnLine(column)}`);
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
    // An index goes to the schema of the one who runs this, not of its table.
    statements.push(
      `CREATE INDEX ${qualified({ ...(table.schema !== undefined && { schema: table.schema }), name: index.name })} ON ${name} (${list(index.columns)})`,
    );
  }
  if (table.comment !== '') {
    statements.push(`COMMENT ON TABLE ${name} IS ${literal(table.comment)}`);
  }
  for (const { name: column, comment } of table.columns) {
    if (comment === '') continue;
    statements.push(
      `COMMENT ON COLUMN ${name}.${quote(column)} IS ${literal(comment)}`,
    );
  }
  return statements;
}

function addForeignKey(foreignKey: DdlForeignKey): string[] {
  const { table, references, onDelete } = foreignKey;
  const lines = [
    `ALTER TABLE ${qualified(table)}`,
    `  ADD CONSTRAINT ${quote(foreignKey.name)} FOREIGN KEY (${list(foreignKey.columns)})`,
    `  REFERENCES ${qualified(references)} (${list(foreignKey.referencedColumns)})`,
  ];
  // Refusing is what it does with no words; there are none for it.
  if (onDelete === 'CASCADE' || onDelete === 'SET NULL') {
    lines.push(`  ON DELETE ${onDelete}`);
  }
  const add = lines.join('\n');
  // The owner of the child must be let refer, whoever runs this.
  return table.schema === undefined || table.schema === references.schema
    ? [add]
    : [
        `GRANT REFERENCES ON ${qualified(references)} TO ${quote(table.schema)}`,
        add,
      ];
}

/** The built-in Oracle dialect (`docs/specs/ddl-oracle.md`). */
export const oracle: DdlDialect = {
  id: 'oracle',
  identifierLimit: { max: 128, unit: 'bytes' },
  commentLimit: { table: 4000, column: 4000, unit: 'bytes' },
  nameGroups: [
    { within: 'schema', kinds: ['table'] },
    { within: 'schema', kinds: ['primaryKey', 'uniqueKey', 'foreignKey'] },
    // A key makes an index of its own name.
    { within: 'schema', kinds: ['primaryKey', 'uniqueKey', 'index'] },
  ],
  oneIndexPerColumns: true,
  noKeyComment: true,
  emptyTextIsNull: true,
  // Quoted names differ by case.
  nameKey: (name) => name,
  identifierProblem: (name) => {
    if (name.includes('"')) return 'holds a double quote';
    return name === 'ROWID' ? 'is a reserved word, quoted too' : undefined;
  },
  mapType,
  foreignKeyType,
  comparableType: (text) => foreignKeyType(text).text,
  referentialAction: (action, on) => {
    const refuses = action === 'restrict' || action === 'none';
    if (refuses) return { text: 'NO ACTION' };
    if (on === 'update') {
      return {
        text: 'NO ACTION',
        note: `oracle has no ON UPDATE; ${action} for parentUpdate is not written, and the update is refused`,
      };
    }
    if (action === 'cascade') return { text: 'CASCADE' };
    return action === 'set-null' ? { text: 'SET NULL' } : undefined;
  },
  createTable,
  addForeignKey,
};
