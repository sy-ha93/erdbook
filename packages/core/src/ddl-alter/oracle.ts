import { oracle, oracleWords } from '../ddl/dialects/oracle.js';
import { wholeOracleType } from '../ddl/dialects/oracle-type.js';
import type { DdlColumn, DdlTable } from '../ddl/types.js';
import { keysOf } from './pairs.js';
import type { AlterLimit, AlterWords, Place } from './words.js';

/** `ALTER` for Oracle (`docs/specs/ddl-oracle-alter.md`). */

const { quote, qualified, list, literal, defaultText, columnLine } =
  oracleWords;

const NOT_NULL = /\s+not\s+null\b/i;
const HIDDEN = /\s+(in)?visible\b/i;

/** The parts of a type text that `MODIFY` changes apart. */
interface Parts {
  /** The type alone. */
  bare: string;
  hidden: boolean;
  /** `GENERATED …`: what makes the values. */
  made: string;
  identity: boolean;
  virtual: boolean;
  /** `NOT NULL` in the text itself. */
  notNull: boolean;
}

function partsOf(type: string): Parts {
  const at = /(?:^|\s)(?:generated\s|as\s*\()/i.exec(type)?.index;
  const head = at === undefined ? type : type.slice(0, at);
  const made = at === undefined ? '' : type.slice(at);
  const identity = /\bas\s+identity\b/i.test(made);
  return {
    bare: head.replace(HIDDEN, '').replace(NOT_NULL, '').trim(),
    hidden: /\binvisible\b/i.test(head),
    made: made.replace(NOT_NULL, '').trim(),
    identity,
    virtual: made !== '' && !identity,
    notNull: NOT_NULL.test(head) || NOT_NULL.test(made),
  };
}

const wholeBare = (type: string): string => wholeOracleType(partsOf(type).bare);

type Family =
  | 'number'
  | 'float'
  | 'text'
  | 'raw'
  | 'long'
  | 'long raw'
  | 'moment'
  | 'interval'
  | 'plain'
  | 'object';

/** A type as the rules look at it. */
interface Sort {
  family: Family;
  /** The name without its sizes: what a foreign key needs the same. */
  name: string;
  sizes: number[];
  whole: string;
}

const PLAIN = /^(?:binary_float|binary_double|rowid|urowid|boolean|bool)$/;

function sortOf(type: string): Sort {
  const whole = wholeBare(type);
  const name = whole.replace(/\([^)]*\)/g, '');
  const sizes = [...whole.matchAll(/\(([^)]*)\)/g)].flatMap(([, inside]) =>
    inside!.split(',').map((one) => Number.parseInt(one, 10)),
  );
  const family: Family =
    name === 'number' || name === 'float'
      ? name
      : /^n?(?:var)?char2?$/.test(name)
        ? 'text'
        : name === 'raw' || name === 'long' || name === 'long raw'
          ? name
          : /^date$|^timestamp\b/.test(name)
            ? 'moment'
            : /^interval /.test(name)
              ? 'interval'
              : PLAIN.test(name)
                ? 'plain'
                : 'object';
  return { family, name, sizes, whole };
}

/** The name two columns of a foreign key must share. */
const linkType = (type: string): string => {
  const { family, name } = sortOf(type);
  return family === 'float' ? 'number' : name;
};

const isLob = (name: string) => /^(?:n?clob)$/.test(name);

/** Whether the server makes one of the other at all, an empty column too (its own answers, 23). */
function converts(from: Sort, to: Sort): boolean {
  if (from.whole === to.whole) return true;
  if (from.family === 'long' && isLob(to.name)) return true;
  if (from.family === 'long raw' && to.name === 'blob') return true;
  return from.family !== 'object' && to.family !== 'object';
}

function limit(before: DdlColumn, after: DdlColumn): AlterLimit | undefined {
  const [x, y] = [partsOf(before.type), partsOf(after.type)];
  if (x.virtual && y.virtual) return undefined;
  if (x.virtual !== y.virtual) {
    return {
      reason: 'Oracle makes no virtual column of another, nor back',
      whole: true,
    };
  }
  if (!converts(sortOf(before.type), sortOf(after.type))) {
    return {
      reason: 'Oracle does not alter a column to or from that type',
      whole: true,
    };
  }
  return y.identity && !x.identity
    ? { reason: 'Oracle makes no column there an identity', whole: false }
    : undefined;
}

const valuesOf: NonNullable<AlterWords['valuesOf']> = (before, after) => {
  const [p, q] = [partsOf(before), partsOf(after)];
  if (p.virtual && q.virtual) {
    return wholeOracleType(p.made) === wholeOracleType(q.made) &&
      valuesOf(p.bare, q.bare) === 'wider'
      ? 'wider'
      : 'computed-anew';
  }
  const [x, y] = [sortOf(before), sortOf(after)];
  if (x.whole === y.whole) return 'wider';
  const [a = NaN, b = 0] = x.sizes;
  const [c = NaN, d = 0] = y.sizes;
  if (x.family === 'number' && y.family === 'number') {
    if (Number.isNaN(c) && y.sizes.length === 0) return 'wider';
    // `number` alone holds any; `number(*,0)` has 38 digits.
    if (x.sizes.length === 0) return 'needs-empty';
    // `number(*,2)` has more digits than `number(38,2)`; with no scale they are one.
    if (Number.isNaN(a) && !Number.isNaN(c) && b !== 0) return 'needs-empty';
    const [p, q] = [a || 38, c || 38];
    return q - d >= p - b && d >= b ? 'wider' : 'needs-empty';
  }
  if (x.family === 'float' && y.family === 'number') {
    return y.sizes.length === 0 ? 'wider' : 'needs-empty';
  }
  if (y.family === 'float') {
    if (x.family === 'float') return c >= a ? 'wider' : 'needs-empty';
    // Its size is in bits.
    return x.family === 'number' && a * 3.33 <= c ? 'wider' : 'needs-empty';
  }
  if (x.family === 'text' && y.family === 'text') {
    const wide = (one: Sort) => one.name.startsWith('n');
    if (wide(x) && !wide(y)) return 'needs-empty';
    const chars = (one: Sort) => wide(one) || / char\)/.test(one.whole);
    // A character outside the first 65,536 takes two of an `nvarchar2`.
    const least = wide(y) && !wide(x) && chars(x) ? a * 2 : a;
    const shorter = c < least || (chars(x) && !chars(y));
    const padded = (one: Sort) => /^n?char$/.test(one.name);
    // Its blanks count: every value is as long as the column.
    if (padded(y) && !padded(x)) return 'converted';
    if (shorter) return padded(x) ? 'needs-empty' : 'length-reduced';
    return 'wider';
  }
  if (x.family === 'raw' && y.family === 'raw') {
    return c < a ? 'length-reduced' : 'wider';
  }
  if (x.family === 'moment' && y.family === 'moment') {
    if (y.name === 'date') {
      return / with time zone$/.test(x.name) ? 'needs-empty' : 'values-cut';
    }
    if (x.name === 'date') {
      if (y.name === 'timestamp') return 'wider';
      return / with time zone$/.test(y.name) ? 'needs-empty' : 'time-zone';
    }
  }
  if (x.name === y.name && x.family !== 'plain') {
    // Digits of the seconds, of the days and of the years.
    return y.sizes.every((size, at) => size >= x.sizes[at]!)
      ? 'wider'
      : 'needs-empty';
  }
  // The server makes a LOB of these; nothing else of another with values.
  return x.family.startsWith('long') && y.family === 'object'
    ? 'wider'
    : 'needs-empty';
};

/** Options of an identity the later text leaves out go back to what the server takes. */
const OPTIONS: readonly (readonly [RegExp, string])[] = [
  [/\bincrement by\b/i, 'INCREMENT BY 1'],
  [/\bminvalue\b/i, 'NOMINVALUE'],
  [/\bmaxvalue\b/i, 'NOMAXVALUE'],
  [/\bcache\b/i, 'CACHE 20'],
  [/\bnocache\b/i, 'CACHE 20'],
  [/\bcycle\b/i, 'NOCYCLE'],
  [/\border\b/i, 'NOORDER'],
  [/\bkeep\b/i, 'NOKEEP'],
  [/\bscale\b/i, 'NOSCALE'],
];

/** Where an identity goes and between what. */
function rangeOf(made: string) {
  const said = (word: string) => {
    const found = new RegExp(`\\b${word}\\s+(-?\\d+)`, 'i').exec(made)?.[1];
    return found === undefined ? undefined : Number(found);
  };
  const down = (said('increment\\s+by') ?? 1) < 0;
  return {
    down,
    min: said('minvalue') ?? (down ? -Infinity : 1),
    max: said('maxvalue') ?? (down ? -1 : Infinity),
  };
}

/** `GENERATED … AS IDENTITY` for one that counts already: it goes on from where it is. */
function identityAnew(was: string, now: string): string {
  const [, mode = '', inside = ''] =
    /^(.*?\bidentity\b)\s*(?:\((.*)\))?\s*$/is.exec(now) ?? [];
  const wanted = inside
    .replace(/\bstart\s+with\s+(?:limit\s+value|-?\d+)/i, '')
    .replace(/,/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const about = (word: string) => word.toLowerCase().replace(/^no|\s.*$/g, '');
  const said = new Set(
    (wanted.match(/[a-z]+/gi) ?? []).map((word) => about(word)),
  );
  const back = new Set(
    OPTIONS.filter(
      ([pattern, text]) => pattern.test(was) && !said.has(about(text)),
    ).map(([, text]) => text),
  );
  // The other way it needs room; the bound behind it may be past already.
  const { down } = rangeOf(now);
  if (down !== rangeOf(was).down) {
    const [ahead, behind] = down
      ? ['NOMINVALUE', 'NOMAXVALUE']
      : ['NOMAXVALUE', 'NOMINVALUE'];
    if (!said.has(about(ahead))) back.add(ahead);
    back.delete(behind);
  }
  const options = [...(wanted === '' ? [] : [wanted]), ...back].join(' ');
  return options === '' ? mode : `${mode} (${options})`;
}

const inKey = (table: DdlTable, { name }: DdlColumn): boolean =>
  table.primaryKey?.columns.includes(name) ?? false;

/** NOT NULL by itself, not by the primary key. */
const ownNotNull = ({ type, notNull }: DdlColumn): boolean => {
  const parts = partsOf(type);
  return notNull || parts.notNull || parts.identity;
};

const indexPlace = ({ schema }: Place, name: string): string =>
  qualified(schema === undefined ? { name } : { schema, name });

/**
 * The server lets a new key stand on an index there that starts with its
 * columns, in any order, and makes none of the key's name: then it is said.
 */
function ownIndex(
  table: DdlTable,
  name: string,
  columns: readonly string[],
): string {
  const other = keysOf(table).some(
    (one) =>
      one.name !== name &&
      one.columns.length >= columns.length &&
      one.columns
        .slice(0, columns.length)
        .every((column) => columns.includes(column)),
  );
  return other
    ? ` USING INDEX (CREATE UNIQUE INDEX ${indexPlace(table, name)} ON ${qualified(table)} (${list(columns)}))`
    : '';
}

const alter = (table: Place, rest: string): string =>
  `ALTER TABLE ${qualified(table)} ${rest}`;

const comment = (what: string, text: string): string =>
  `COMMENT ON ${what} IS ${literal(text)}`;

export const oracleAlter: AlterWords = {
  keysFirst: true,
  mergesKeys: false,
  childIndex: false,
  // A column of another kind does not fit the foreign keys on it, and an
  // index holds the expression of a virtual one. One with a time zone is
  // indexed by an expression.
  holds: ({ before, after }) => {
    const [x, y] = [partsOf(before.type), partsOf(after.type)];
    return x.virtual
      ? wholeOracleType(x.made) !== wholeOracleType(y.made) ||
          wholeBare(before.type) !== wholeBare(after.type)
      : linkType(before.type) !== linkType(after.type) ||
          (sortOf(before.type).name === 'timestamp with time zone' &&
            wholeBare(before.type) !== wholeBare(after.type));
  },
  everyKeyHolds: true,
  limit,
  linkType,
  ownNotNull,
  keyable: ({ type }) => !/^(?:object|long)/.test(sortOf(type).family),
  // Tables, constraints and indexes are three groups: one is on the safe side.
  keyNamesInSchema: () => true,
  linkNamesInSchema: true,
  namesPrimaryKey: true,
  renamesForeignKey: false,
  frame: {
    begin: [
      '-- Oracle commits each statement; one that fails leaves the ones before it done.',
      '-- In SQL*Plus, run WHENEVER SQLERROR EXIT and SET DEFINE OFF first: it goes on after an error by itself.',
    ],
    end: [],
  },
  schemaOf: (schema) => schema ?? '',
  movesApart: false,
  staysInSchema: true,
  keepsCounting: true,
  countsOnce: { counts: (type) => partsOf(type).identity, stops: true },
  countingAtRisk: (from, to) => {
    const [x, y] = [partsOf(from), partsOf(to)];
    if (!x.identity || !y.identity) return false;
    const [was, now] = [rangeOf(x.made), rangeOf(y.made)];
    return was.down !== now.down || now.min > was.min || now.max < was.max;
  },
  oneInTable: (type) => sortOf(type).family.startsWith('long'),
  computes: (type) => partsOf(type).virtual,
  // An empty text is NULL.
  emptyDefault: (column) =>
    /^\(?\s*(?:''|null)\s*\)?$/i.test(defaultText(column)),
  impliedSize: new Map(),
  nameKey: oracle.nameKey,
  typeKey: wholeOracleType,
  defaultKey: (column) =>
    column.default === undefined ? '' : defaultText(column),
  isAuto: (type) => partsOf(type).made !== '',
  bareType: (type) => {
    const { bare, made, virtual } = partsOf(type);
    return virtual ? `${bare} ${made}`.trim() : bare;
  },
  valuesOf,
  bitsPadRight: false,
  action: (text) => text ?? 'NO ACTION',
  qualified,
  dropForeignKey: (table, name) =>
    alter(table, `DROP CONSTRAINT ${quote(name)}`),
  dropIndex: (table, name) => `DROP INDEX ${indexPlace(table, name)}`,
  dropKeys: (table, keys) =>
    keys.map(({ kind, name }) =>
      kind === 'index'
        ? `DROP INDEX ${indexPlace(table, name)}`
        : alter(table, `DROP CONSTRAINT ${quote(name)}`),
    ),
  renameTable: (from, to) => [alter(from, `RENAME TO ${quote(to.name)}`)],
  renameColumn: (table, from, to) =>
    alter(table, `RENAME COLUMN ${quote(from)} TO ${quote(to)}`),
  // The index of a key has its name, and keeps it when the key gets another.
  renameKey: (table, { kind, name }, to) => [
    ...(kind === 'index'
      ? []
      : [alter(table, `RENAME CONSTRAINT ${quote(name)} TO ${quote(to)}`)]),
    `ALTER INDEX ${indexPlace(table, name)} RENAME TO ${quote(to)}`,
  ],
  // Never asked: a foreign key is made anew (`renamesForeignKey`).
  renameConstraint: (table, from, to) =>
    alter(table, `RENAME CONSTRAINT ${quote(from)} TO ${quote(to)}`),
  dropColumn: (table, { name }) => alter(table, `DROP COLUMN ${quote(name)}`),
  // Never asked: a key has no comment.
  commentKey: (table, key) => ({
    text: `COMMENT ON INDEX ${indexPlace(table, key.name)} IS ''`,
  }),
  alterTable({ before, after, changes, added, addKeys, keptKeys }) {
    const out: string[] = [];
    const run = (rest: string) => out.push(alter(after, rest));
    const isVirtual = ({ type }: DdlColumn) => partsOf(type).virtual;
    const see = (name: string, x: Parts, y: Parts) => {
      if (x.hidden === y.hidden) return;
      run(`MODIFY (${quote(name)} ${y.hidden ? 'INVISIBLE' : 'VISIBLE'})`);
    };
    // One LONG goes before another comes.
    const ofLong = ({ before: x }: { before: DdlColumn }) =>
      Number(sortOf(x.type).family.startsWith('long'));
    let moved = false;
    for (const { before: x, after: y, limit: held } of [...changes].sort(
      (a, b) => ofLong(b) - ofLong(a),
    )) {
      if (held?.whole || isVirtual(x)) continue;
      const [was, now] = [partsOf(x.type), partsOf(y.type)];
      const column = quote(y.name);
      let notNull = ownNotNull(x);
      if (was.identity && !now.identity) {
        run(`MODIFY (${column} DROP IDENTITY)`);
        // Its NOT NULL goes along, one written out too.
        notNull = false;
      }
      const retyped = wholeBare(x.type) !== wholeBare(y.type);
      moved ||=
        retyped &&
        sortOf(x.type).family.startsWith('long') &&
        sortOf(y.type).family === 'object';
      // One that does not begin to count keeps its default.
      const wanted = now.identity && !was.identity ? x : y;
      const differs =
        oracleAlter.defaultKey(x) !== oracleAlter.defaultKey(wanted);
      const parts = [
        ...(retyped ? [now.bare] : []),
        // The earlier one may not fit the new type.
        ...(differs || (retyped && wanted.default !== undefined)
          ? [
              `DEFAULT ${wanted.default === undefined ? 'NULL' : defaultText(wanted)}`,
            ]
          : []),
        ...(ownNotNull(y) && !notNull ? ['NOT NULL'] : []),
        ...(!ownNotNull(y) && notNull && !inKey(after, y) ? ['NULL'] : []),
      ];
      if (parts.length > 0) run(`MODIFY (${column} ${parts.join(' ')})`);
      if (
        was.identity &&
        now.identity &&
        wholeOracleType(was.made) !== wholeOracleType(now.made)
      ) {
        run(`MODIFY (${column} ${identityAnew(was.made, now.made)})`);
      }
      see(y.name, was, now);
    }
    // A virtual column may read a new one.
    const last = (one: DdlColumn) => Number(isVirtual(one));
    for (const column of [...added].sort((a, b) => last(a) - last(b))) {
      run(`ADD (${columnLine(column)})`);
    }
    for (const { before: x, after: y, limit: held } of changes) {
      if (held?.whole || !isVirtual(x)) continue;
      const [was, now] = [partsOf(x.type), partsOf(y.type)];
      const differs =
        wholeOracleType(`${was.bare} ${was.made}`) !==
        wholeOracleType(`${now.bare} ${now.made}`);
      let notNull = ownNotNull(x);
      const parts: string[] = [];
      if (differs) {
        // A constraint holds the expression.
        if (notNull) parts.push('NULL');
        notNull = false;
        parts.push(`${now.bare} ${now.made}`.trim());
      }
      if (notNull !== ownNotNull(y)) {
        parts.push(ownNotNull(y) ? 'NOT NULL' : 'NULL');
      }
      for (const part of parts) run(`MODIFY (${quote(y.name)} ${part})`);
      see(y.name, was, now);
    }
    if (moved) {
      // The rows are elsewhere now, and the server leaves the indexes behind.
      for (const { name } of keptKeys) {
        out.push(`ALTER INDEX ${indexPlace(after, name)} REBUILD`);
      }
    }
    for (const { kind, name, columns } of addKeys) {
      if (kind === 'index') {
        out.push(
          `CREATE INDEX ${indexPlace(after, name)} ON ${qualified(after)} (${list(columns)})`,
        );
      } else {
        run(
          `ADD CONSTRAINT ${quote(name)} ${kind === 'primary' ? 'PRIMARY KEY' : 'UNIQUE'} (${list(columns)})${ownIndex(after, name, columns)}`,
        );
      }
    }
    if (before.comment !== after.comment) {
      out.push(comment(`TABLE ${qualified(after)}`, after.comment));
    }
    for (const column of [
      ...changes.filter((one) => one.comment).map((one) => one.after),
      ...added.filter((one) => one.comment !== ''),
    ]) {
      out.push(
        comment(
          `COLUMN ${qualified(after)}.${quote(column.name)}`,
          column.comment,
        ),
      );
    }
    return out;
  },
  implicitIndexes: () => new Map(),
};
