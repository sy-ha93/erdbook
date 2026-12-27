import { ddlDialects } from '../ddl/dialects/index.js';
import { exportPhysical } from '../ddl/export.js';
import { CascadePaths } from '../ddl/cascades.js';
import { utf8Length } from '../ddl/names.js';
import { ddlPrerequisites } from '../ddl/prerequisites.js';
import type { DdlColumn, DdlForeignKey } from '../ddl/types.js';
import type { ReadonlyModel } from '../model/types.js';
import {
  type AlterKey,
  type AlterSide,
  type AlterTable,
  alterSide,
  keysOf,
  labelOf,
  paired,
  placeKey,
  required,
} from './pairs.js';
import {
  isRemade,
  oldNames,
  type SqliteChange,
  SqliteChecks,
  sqliteStatements,
} from './sqlite.js';
import type {
  AlterWarning,
  AlterWarningCode,
  DdlAlter,
  DdlAlterDialect,
} from './types.js';
import {
  type AlterLimit,
  type AlterWords,
  alterWords,
  type ColumnChange,
} from './words.js';

/** A table of both sides and what of it changes. */
interface TablePair {
  before: AlterTable;
  after: AlterTable;
  columns: [DdlColumn, DdlColumn][];
  added: DdlColumn[];
  removed: DdlColumn[];
  /** Later column name of an earlier one that stays. */
  later: ReadonlyMap<string, string>;
  dropKeys: AlterKey[];
  addKeys: AlterKey[];
  renameKeys: [AlterKey, AlterKey][];
  /** Those that stay with their name. */
  sameKeys: [AlterKey, AlterKey][];
  changes: ColumnChange[];
  /** New keys that a column left as it is cannot be in. */
  unmade: AlterKey[];
  /** Added once a removed one has gone (`oneInTable`). */
  waiting: DdlColumn[];
  /** A column of such a type is in the way. */
  stuck: boolean;
  /** Keys that go and come back the same, for a column of theirs that changes. */
  again: Set<AlterKey>;
}

const sameList = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((one, at) => one === b[at]);

/**
 * The statements that make a database of `before` one of `after`
 * (`docs/specs/ddl-alter.md`): a draft for a person to check. Tables and
 * columns pair by id, so a new name is a `RENAME`; a `DROP` that loses data is
 * written as a comment. Pure, and never runs anything.
 */
export function ddlAlter(
  before: ReadonlyModel,
  after: ReadonlyModel,
  dialect: DdlAlterDialect,
): DdlAlter {
  const of = (model: ReadonlyModel) => {
    let side: AlterSide = { tables: [], foreignKeys: [] };
    const { issues } = exportPhysical(
      model,
      ddlDialects[dialect],
      ({ tables, foreignKeys }) => {
        side = alterSide(
          model,
          tables,
          foreignKeys,
          ddlDialects[dialect].noSchemas,
        );
        return '';
      },
    );
    return { side, issues };
  };
  const a = of(before);
  const b = of(after);
  const issues = { before: a.issues, after: b.issues };
  if ([...a.issues, ...b.issues].some(({ severity }) => severity === 'error')) {
    return { text: '', statements: 0, commented: 0, warnings: [], issues };
  }
  const draft = new Draft(alterWords[dialect], dialect);
  const had = ddlPrerequisites(before, ddlDialects[dialect]);
  const needs = ddlPrerequisites(after, ddlDialects[dialect]);
  for (const kind of ['schemas', 'types'] as const) {
    for (const name of needs[kind]) {
      if (had[kind].includes(name)) continue;
      draft.warn(
        'prerequisite',
        '',
        `${kind === 'schemas' ? 'schema' : 'type'} ${name} is new and is not created here`,
        { name },
      );
    }
  }
  draft.compare(a.side, b.side);
  return {
    text: draft.text(after.manifest?.data.id ?? ''),
    statements: draft.statements,
    commented: draft.commented,
    warnings: draft.warnings,
    issues,
  };
}

class Draft {
  readonly warnings: AlterWarning[] = [];
  statements = 0;
  commented = 0;
  readonly #lines: string[] = [];
  /** The changes that leave other values: two may become the same. */
  readonly #other = new Set<ColumnChange>();

  constructor(
    private readonly words: AlterWords,
    private readonly dialect: DdlAlterDialect,
  ) {}

  warn(
    code: AlterWarningCode,
    table: string,
    message: string,
    more: { name?: string; from?: string; to?: string } = {},
  ): void {
    this.warnings.push({ code, table, ...more, message });
    this.#lines.push(`-- warning: ${oneLine(message)}`);
  }

  #run(...statements: string[]): void {
    for (const statement of statements) {
      this.#lines.push(`${statement};`);
      // What SQLite's draft writes for itself is no change.
      if (!/\btemp\.erdbook_check/.test(statement)) this.statements += 1;
    }
  }

  /** A statement that loses data: a person takes the `-- ` away. */
  #comment(statement: string): void {
    this.#lines.push(
      // PostgreSQL ends a comment at a lone CR too; a name may have one.
      `-- ${statement};`.replace(/\r\n|\r|\n/g, (end) => `${end}-- `),
    );
    this.commented += 1;
  }

  text(modelId: string): string {
    const head = [
      '-- erdbook ALTER draft',
      `-- model: ${oneLine(modelId)}`,
      `-- dialect: ${this.dialect}`,
      '-- Not run by erdbook. Check it, and try it on a copy of the database first.',
      '-- It starts from the database the DDL of the earlier version makes. Names of keys may differ in yours.',
      '-- It does not know views, triggers, CHECKs or the data.',
    ];
    if (this.commented > 0) {
      head.push(
        '-- A statement that loses data or makes an index anew is a comment; take the "-- " away to run it.',
      );
    }
    if (this.statements + this.commented === 0) {
      return [...head, '', ...this.#lines, '-- Nothing to change.', ''].join(
        '\n',
      );
    }
    const { begin, end } = this.words.frame;
    return [...head, '', ...begin, ...this.#lines, ...end, ''].join('\n');
  }

  compare(before: AlterSide, after: AlterSide): void {
    const { words } = this;
    const tables = paired(
      before.tables,
      after.tables,
      ({ id }) => id,
      ({ table }) => this.#key(table),
    );
    if (words.staysInSchema) this.#apart(tables, before, after);
    const pairs = pairsOf(tables.pairs, after.foreignKeys, words);
    keepKeyNames(before, after, pairs, words);
    const laterOf = new Map(pairs.map((pair) => [pair.before.key, pair]));
    const links = this.#foreignKeys(before, after, laterOf);

    const remade = words.remakes
      ? this.#remade(pairs, links, after)
      : new Map<TablePair, SqliteChange>();
    const start = this.#lines.length;
    const usedNames = new Set(
      [before, after].flatMap((side) =>
        side.tables.flatMap(({ table }) =>
          [table, ...keysOf(table)].map(({ name }) => words.nameKey(name)),
        ),
      ),
    );
    const checks = new SqliteChecks(usedNames);
    const passing = oldNames([...remade.values()], usedNames);

    // 1. What stands in the way, under the earlier names.
    for (const { key, implicit } of words.remakes ? [] : links.drop) {
      this.#run(words.dropForeignKey(key.table, key.name));
      if (implicit) this.#run(words.dropIndex(key.table, key.name));
    }
    if (words.keysFirst) {
      for (const pair of pairs) {
        this.#run(...words.dropKeys(pair.before.table, pair.dropKeys));
        pair.dropKeys = [];
      }
    }

    // 2. Names. In PostgreSQL tables and their keys are one group.
    const namesOf = (side: readonly AlterTable[]): Place[] =>
      side.flatMap(({ table }) => [
        placeOf(table),
        ...keysOf(table)
          .filter(({ kind }) => words.keyNamesInSchema(kind))
          .map(({ name }) => ({ ...placeOf(table), name })),
      ]);
    const linkNames = (side: AlterSide): Place[] =>
      words.linkNamesInSchema
        ? side.foreignKeys.map(({ table, name }) => ({
            ...placeOf(table),
            name,
          }))
        : [];
    const wantedNames = [...namesOf(after.tables), ...linkNames(after)];
    const there = [...namesOf(before.tables), ...linkNames(before)];
    for (const { table, label } of tables.removed) {
      const keys = keysOf(table).filter(({ kind }) =>
        words.keyNamesInSchema(kind),
      );
      const aside = this.#aside(
        keys.map(({ name }) => ({ ...placeOf(table), name })),
        wantedNames,
        there,
        () => label,
      );
      for (const { from, to } of aside) {
        there.push(to);
        const key = keys.find(({ name }) => name === from.name)!;
        this.#run(...words.renameKey(table, key, to.name));
      }
    }
    const tablesAside = this.#aside(
      tables.removed.map(({ table }) => placeOf(table)),
      wantedNames,
      there,
      labelOf,
    );
    const renamed = words.remakes
      ? this.#renamedColumns(pairs, tables.removed, tablesAside)
      : [];
    if (renamed.length > 0) this.#run(checks.before(renamed));
    this.#rename(
      [
        ...pairs.map(({ before: x, after: y }) => ({
          from: placeOf(x.table),
          to: placeOf(y.table),
        })),
        ...tablesAside,
      ],
      [...there, ...wantedNames],
      (from, to) => words.renameTable(from, to),
    );
    const columnsAside = new Map<TablePair, Aside[]>();
    for (const pair of pairs) {
      const { table, label } = pair.after;
      const aside = this.#aside(
        pair.removed.map(({ name }) => ({ name })),
        table.columns.map(({ name }) => ({ name })),
        [],
        () => label,
      );
      columnsAside.set(pair, aside);
      this.#rename(
        [
          ...pair.columns.map(([x, y]) => ({
            from: { name: x.name },
            to: { name: y.name },
          })),
          ...aside,
        ],
        [...pair.before.table.columns, ...table.columns].map(({ name }) => ({
          name,
        })),
        (from, to) => [words.renameColumn(table, from.name, to.name)],
      );
    }
    if (renamed.length > 0) {
      // Removed columns that made way have their passing names by now.
      this.#run(
        checks.named(
          renamed.map(([table, column, to, name]) => [
            table!,
            column!,
            to!,
            [...columnsAside]
              .find(([pair]) => pair.after.table.name === to)?.[1]
              .find(({ from }) => from.name === column)?.to.name ?? name!,
          ]),
        ),
      );
    }
    for (const {
      after: { table },
      renameKeys,
    } of pairs) {
      for (const [x, y] of renameKeys) {
        // A constraint's goes with the foreign keys' below: one group.
        if (words.renamesForeignKey && x.kind !== 'index') continue;
        this.#run(...words.renameKey(table, x, y.name));
      }
    }
    for (const { table, key } of words.remakes ? [] : after.tables) {
      const own = pairs.find(({ after: one }) => one.key === key);
      const renames = [
        ...(words.renamesForeignKey ? (own?.renameKeys ?? []) : []).filter(
          ([x]) => x.kind !== 'index',
        ),
        ...links.rename.filter(([, y]) => placeKey(y.table) === key),
      ];
      this.#rename(
        renames.map(([x, y]) => ({
          from: { name: x.name },
          to: { name: y.name },
        })),
        [
          ...[...before.foreignKeys, ...after.foreignKeys],
          // A unique key's index is one of the names of its schema.
          ...[...before.tables, ...after.tables].flatMap((one) => [
            one.table,
            ...keysOf(one.table),
          ]),
        ].map(({ name }) => ({ name })),
        (from, to) => [words.renameConstraint(table, from.name, to.name)],
      );
    }

    // 3. Tables, columns, keys.
    for (const { table } of words.remakes ? [] : tables.added) {
      this.#run(...ddlDialects[this.dialect].createTable(table));
    }
    for (const pair of pairs) this.#alter(pair, columnsAside.get(pair)!);
    if (words.remakes) {
      this.#linkWarnings(links, pairs, remade);
      this.#parentKeysGone(before, laterOf);
      for (const [pair, change] of remade) {
        change.kept = pair.removed.map((column) => ({
          ...column,
          name: laterName(column, columnsAside.get(pair)!),
          notNull: required(pair.before.table, column),
        }));
      }
      this.#run(
        ...sqliteStatements(
          tables.added.map(({ table, key }) => [
            table,
            after.foreignKeys.filter((one) => placeKey(one.table) === key),
          ]),
          [...remade.values()],
          passing,
          checks,
        ),
      );
    }

    // 4. What loses data.
    for (const pair of pairs) this.#dropColumns(pair, columnsAside.get(pair)!);
    this.#dropTables(
      tables.removed,
      tablesAside,
      (words.remakes ? [] : before.foreignKeys).filter(
        (key) => !links.drop.some((link) => link.key === key),
      ),
    );

    if (words.remakes) {
      if (this.statements > 0) {
        this.#checked(
          start,
          checks,
          before,
          after,
          tables.added,
          remade,
          passing,
        );
      }
      return;
    }

    // 5. Foreign keys, once every column has its type.
    const old = new Set(pairs.map(({ after: { key } }) => key));
    for (const { key, again } of links.add) {
      const label = labelOf(key.table);
      if (!joins(key, pairs, words)) {
        this.warn(
          'key-not-made',
          label,
          `${label}: the foreign key ${key.name} is not made; a column of it is left as it is`,
          { name: key.name },
        );
        continue;
      }
      if (
        (!again || this.#unlike(key, pairs)) &&
        old.has(placeKey(key.table))
      ) {
        this.#parentless(key);
      }
      this.#run(...ddlDialects[this.dialect].addForeignKey(key));
    }
  }

  /** Whether the values of one side change and the other's do not: both changing alike still fit. */
  #unlike(key: DdlForeignKey, pairs: readonly TablePair[]): boolean {
    return key.columns.some((name, at) => {
      const parent = key.referencedColumns[at]!;
      const [x, y] = [
        columnNow(pairs, key.table, name),
        columnNow(pairs, key.references, parent),
      ].map((one) => one !== undefined && this.#other.has(one));
      return x !== y;
    });
  }

  #parentless(key: DdlForeignKey): void {
    const label = labelOf(key.table);
    this.warn(
      'add-foreign-key',
      label,
      `${label}: the foreign key ${key.name} fails if a row has no parent in ${labelOf(key.references)}`,
      { name: key.name },
    );
  }

  /** SQLite: what of each table changes, and every index that goes and comes back for it. */
  #remade(
    pairs: readonly TablePair[],
    links: Links,
    after: AlterSide,
  ): Map<TablePair, SqliteChange> {
    const out = new Map<TablePair, SqliteChange>();
    for (const pair of pairs) {
      const { key, table, label } = pair.after;
      const own = (one: DdlForeignKey) => placeKey(one.table) === key;
      const change: SqliteChange = {
        after: table,
        links: after.foreignKeys.filter(own),
        newLinks: links.add
          .filter((link) => !link.again && own(link.key))
          .map((link) => link.key),
        unlinks: links.drop.some(
          (link) => !link.again && placeKey(link.key.table) === pair.before.key,
        ),
        checks: false,
        columns: pair.columns,
        altered: pair.changes.some(
          (one) => one.type || one.default || one.notNull,
        ),
        added: pair.added,
        kept: [],
        dropKeys: pair.dropKeys,
        addKeys: pair.addKeys,
      };
      const anew = isRemade(change);
      const textOnly =
        pair.before.table.comment !== table.comment ||
        pair.changes.some(({ comment }) => comment) ||
        links.rename.some(([, one]) => own(one)) ||
        [...pair.renameKeys, ...pair.sameKeys].some(
          ([x, y]) =>
            x.kind !== 'index' &&
            (x.name !== y.name || (x.comment ?? '') !== (y.comment ?? '')),
        );
      if (anew) {
        this.warn(
          'table-remade',
          label,
          `${label} is made anew and its rows are copied; triggers, CHECKs, COLLATEs and indexes that are not in the model are not made again`,
        );
      } else if (textOnly) {
        this.warn(
          'text-only',
          label,
          `${label}: only comments or names of constraints change; sqlite keeps them in the text of the table, and they are left as they are`,
        );
      }
      const goes = ([x, y]: [AlterKey, AlterKey]) =>
        x.kind === 'index' &&
        (anew || x.name !== y.name || (x.comment ?? '') !== (y.comment ?? ''));
      for (const list of ['sameKeys', 'renameKeys'] as const) {
        for (const [x, y] of pair[list].filter(goes)) {
          pair.dropKeys.push(x);
          pair.addKeys.push(y);
        }
        pair[list] = pair[list].filter(
          (both) => !goes(both) && both[0].kind === 'index',
        );
      }
      out.set(pair, change);
    }
    return out;
  }

  /** The columns of the tables where a name changes: `[earlier table, column, table, column]`. */
  #renamedColumns(
    pairs: readonly TablePair[],
    removed: readonly AlterTable[],
    aside: readonly Aside[],
  ): string[][] {
    const out: string[][] = [];
    for (const { before, after, later } of pairs) {
      const [x, y] = [before.table, after.table];
      const added = new Set(
        y.columns.map(({ name }) => this.words.nameKey(name)),
      );
      const stays = x.columns.every(({ name }) =>
        later.has(name)
          ? later.get(name) === name
          : !added.has(this.words.nameKey(name)),
      );
      if (x.name === y.name && stays) continue;
      for (const { name } of x.columns) {
        out.push([x.name, name, y.name, later.get(name) ?? name]);
      }
    }
    for (const { from, to } of aside) {
      const table = removed.find((one) => one.table.name === from.name)!.table;
      for (const { name } of table.columns) {
        out.push([from.name, name, to.name, name]);
      }
    }
    return out;
  }

  /** SQLite: the first and the last statements, which see that all went well. */
  #checked(
    start: number,
    checks: SqliteChecks,
    before: AlterSide,
    after: AlterSide,
    added: readonly AlterTable[],
    remade: ReadonlyMap<TablePair, SqliteChange>,
    old: ReadonlyMap<SqliteChange, string>,
  ): void {
    const { nameKey } = this.words;
    const indexes = ({ table }: AlterTable) =>
      table.indexes.map(({ name }) => name);
    const had = new Set(
      before.tables
        .flatMap((one) => [one.table.name, ...indexes(one)])
        .map(nameKey),
    );
    const names = after.tables.flatMap((one) => [
      one.table.name,
      ...indexes(one),
    ]);
    const known = [...remade].flatMap(([{ before: one }, change]) =>
      old.has(change)
        ? one.table.columns.map(({ name }) => [one.table.name, name])
        : [],
    );
    this.#lines.splice(
      start,
      0,
      ...checks
        .begin(known, [
          ...names.filter((name) => !had.has(nameKey(name))),
          ...old.values(),
        ])
        .map((one) => `${one};`),
    );
    const touched = [
      ...added,
      ...[...remade]
        .filter(
          ([pair, change]) =>
            old.has(change) ||
            pair.added.length > 0 ||
            pair.before.table.name !== pair.after.table.name ||
            pair.columns.some(([x, y]) => x.name !== y.name),
        )
        .map(([pair]) => pair.after),
    ];
    this.#run(
      ...checks.end(
        touched.flatMap(({ table }) =>
          table.columns.map(({ name }) => [table.name, name]),
        ),
        after.tables.flatMap((one) =>
          indexes(one).map((name) => [one.table.name, name]),
        ),
      ),
    );
  }

  /** SQLite: a removed table keeps its foreign key, whose parent may have lost the key it needs. */
  #parentKeysGone(
    before: AlterSide,
    laterOf: ReadonlyMap<string, TablePair>,
  ): void {
    for (const key of before.foreignKeys) {
      const parent = laterOf.get(placeKey(key.references));
      if (laterOf.has(placeKey(key.table)) || parent === undefined) continue;
      const columns = key.referencedColumns.map(
        (name) => parent.later.get(name) ?? name,
      );
      const stands = keysOf(parent.after.table).some(
        (one) =>
          one.kind !== 'index' &&
          one.columns.length === columns.length &&
          one.columns.every((name) => columns.includes(name)),
      );
      if (stands) continue;
      const [label, to] = [labelOf(key.table), parent.after.label];
      this.warn(
        'parent-key-gone',
        label,
        `${label}: its foreign key ${key.name} needs a key of ${to} that is not there any more; until ${label} is dropped, rows of ${to} cannot be changed or deleted`,
        { name: key.name, to },
      );
    }
  }

  #linkWarnings(
    links: Links,
    pairs: readonly TablePair[],
    remade: ReadonlyMap<TablePair, SqliteChange>,
  ): void {
    for (const [{ after: table }, change] of remade) {
      for (const { key, again } of links.add) {
        if (placeKey(key.table) !== table.key) continue;
        // A column that is new and empty has no value to look up.
        if (!isRemade(change) || (again && !this.#unlike(key, pairs))) continue;
        change.checks = true;
        this.#parentless(key);
      }
    }
  }

  /** A table whose schema changes is a removed one and a new one. */
  #apart(
    tables: {
      pairs: [AlterTable, AlterTable][];
      removed: AlterTable[];
      added: AlterTable[];
    },
    before: AlterSide,
    after: AlterSide,
  ): void {
    const { schemaOf } = this.words;
    const stays = ([x, y]: [AlterTable, AlterTable]) =>
      schemaOf(x.table.schema) === schemaOf(y.table.schema);
    const apart = tables.pairs.filter((pair) => !stays(pair));
    if (apart.length === 0) return;
    for (const [x, y] of apart) {
      this.warn(
        'table-not-moved',
        y.label,
        `${x.label} should become ${y.label}; ${this.dialect} moves no table to another schema, so a new one without rows is made: copy the rows before its foreign keys`,
        { from: x.label, to: y.label },
      );
      for (const { name, type } of y.table.columns) {
        if (!this.words.countsOnce?.counts(type)) continue;
        this.warn(
          'auto-increment',
          y.label,
          `${y.label}.${name} counts from its start again; make it GENERATED BY DEFAULT to copy the rows, then set START WITH LIMIT VALUE`,
          { name, from: '', to: type },
        );
      }
    }
    const pairs = tables.pairs.filter(stays);
    const [had, has] = [0, 1].map(
      (side) => new Set(pairs.map((pair) => pair[side as 0 | 1])),
    );
    tables.pairs = pairs;
    tables.removed = before.tables.filter((one) => !had!.has(one));
    tables.added = after.tables.filter((one) => !has!.has(one));
  }

  /** Whether the column's default gives a row a value. */
  #fills(column: DdlColumn): boolean {
    return column.default !== undefined && !this.words.emptyDefault?.(column);
  }

  /** Which name it is for the DBMS. */
  #key({ schema, name }: Place): string {
    const { nameKey, schemaOf } = this.words;
    return JSON.stringify([nameKey(schemaOf(schema)), nameKey(name)]);
  }

  /** A new name for each of `removed` whose name one of `after` takes: it stays until its `DROP` runs. */
  #aside(
    removed: readonly Place[],
    after: readonly Place[],
    there: readonly Place[],
    tableOf: (one: Place) => string,
  ): Aside[] {
    const { identifierLimit: limit } = ddlDialects[this.dialect];
    const taken = new Set(
      [...removed, ...after, ...there].map((one) => this.#key(one)),
    );
    const wanted = new Set(after.map((one) => this.#key(one)));
    return removed
      .filter((one) => wanted.has(this.#key(one)))
      .map((from) => {
        const base =
          utf8Length(from.name) + 8 > limit.max ? 'erdbook' : from.name;
        let to = { ...from, name: `${base}_old` };
        for (let n = 2; taken.has(this.#key(to)); n += 1) {
          to = { ...from, name: `${base}_old${n}` };
        }
        taken.add(this.#key(to));
        const table = tableOf(from);
        const name = labelOf(from) === table ? table : from.name;
        this.warn(
          'name-in-use',
          table,
          `another takes the name ${table === name ? '' : `${table}.`}${name}; the removed one is ${to.name} until it is dropped`,
          { name, to: to.name },
        );
        return { from, to };
      });
  }

  /**
   * Renames in an order where no name is taken twice, through a passing name
   * for a circle. `names`: every name there is or will be, never a passing one.
   */
  #rename(
    list: readonly Aside[],
    names: readonly Place[],
    write: (from: Place, to: Place) => string[],
  ): void {
    const key = (one: Place) => this.#key(one);
    const used = new Set(names.map(key));
    for (const { from, to } of list) used.add(key(from)).add(key(to));
    /** A name free in the schemas of all of `places`. */
    const passing = (from: number, ...places: Place[]): string => {
      for (let n = from; ; n += 1) {
        const name = `erdbook_tmp_${n}`;
        const keys = places.map((one) => key({ ...one, name }));
        if (keys.some((one) => used.has(one))) continue;
        for (const one of keys) used.add(one);
        return name;
      }
    };
    const run = (from: Place, to: Place) => {
      const steps = [from];
      if (
        this.words.movesApart &&
        schemaOf(from.schema) !== schemaOf(to.schema) &&
        from.name !== to.name
      ) {
        const renamed = { ...from, name: to.name };
        const moved = { ...to, name: from.name };
        if (!used.has(key(renamed))) steps.push(renamed);
        else if (!used.has(key(moved))) steps.push(moved);
        else {
          const name = passing(1, from, to);
          steps.push({ ...from, name }, { ...to, name });
        }
      }
      steps.push(to);
      for (let at = 1; at < steps.length; at += 1) {
        this.#run(...write(steps[at - 1]!, steps[at]!));
      }
    };
    const { schemaOf } = this.words;
    let left = list.filter(
      ({ from, to }) =>
        from.name !== to.name || schemaOf(from.schema) !== schemaOf(to.schema),
    );
    while (left.length > 0) {
      const taken = new Set(left.map(({ from }) => key(from)));
      const free = left.filter(
        ({ from, to }) => key(from) === key(to) || !taken.has(key(to)),
      );
      if (free.length > 0) {
        for (const { from, to } of free) run(from, to);
        left = left.filter((one) => !free.includes(one));
        continue;
      }
      const [first, ...rest] = left;
      const { from, to } = first!;
      const aside = { ...from, name: passing(left.length, from) };
      run(from, aside);
      left = [...rest, { from: aside, to }];
    }
  }

  /** Where a table counts in one column, one that goes on counting until it is dropped is in the way. */
  #countsOnce({ before, after, changes, added, removed }: TablePair) {
    const { countsOnce } = this.words;
    if (countsOnce === undefined) return added;
    const counts = ({ type }: DdlColumn) => countsOnce.counts(type);
    const stays =
      removed.some(counts) ||
      changes.some(
        ({ before: x, after: y, limit }) =>
          counts(x) && (limit?.whole || (!countsOnce.stops && !counts(y))),
      );
    if (!stays || !before.table.columns.some(counts)) return added;
    return added.map((column) => {
      if (!counts(column)) return column;
      this.warn(
        'not-altered',
        after.label,
        `${after.label}.${column.name}: ${column.type} is added without IDENTITY; another column of the table has it still`,
        { name: column.name, from: '', to: column.type },
      );
      const type = this.words.bareType(column.type);
      // In the primary key it cannot take NULL.
      const notNull =
        after.table.primaryKey?.columns.includes(column.name) ?? false;
      return { ...column, type, notNull };
    });
  }

  /** Where a table has one column of a type, a new one waits for the earlier to go. */
  #waits(
    { after, waiting, stuck }: TablePair,
    added: readonly DdlColumn[],
  ): readonly DdlColumn[] {
    if (!stuck) return added;
    return added.filter((column) => {
      if (!this.words.oneInTable!(column.type)) return true;
      waiting.push(column);
      this.warn(
        'not-altered',
        after.label,
        `${after.label}.${column.name}: ${column.type} is not added; a table has one column of that type, and another is there still`,
        { name: column.name, from: '', to: column.type },
      );
      return false;
    });
  }

  #alter(pair: TablePair, aside: readonly Aside[]): void {
    const { before, after, changes, addKeys } = pair;
    const { table, label } = after;
    const added = this.#waits(pair, this.#countsOnce(pair));
    for (const change of changes) {
      const { before: x, after: y, type, notNull, limit } = change;
      const at = `${label}.${y.name}`;
      const more = { name: y.name, from: x.type, to: y.type };
      if (limit !== undefined) {
        const nulls = (one: boolean) =>
          type ? '' : one ? ' NOT NULL' : ' NULL';
        const from = x.type + nulls(required(before.table, x));
        const to = y.type + nulls(required(table, y));
        this.warn(
          'not-altered',
          label,
          `${at}: ${from} should become ${to}; ${limit.reason}, so ${limit.whole ? 'the column is left as it is' : 'that part is left as it is'}`,
          { name: y.name, from, to },
        );
      }
      if (type) {
        const failing =
          !/int/i.test(x.type) && this.words.numbers?.(table, y) === true;
        const kind = failing
          ? 'type-changed'
          : typeChange(
              this.words.bareType(x.type),
              this.words.bareType(y.type),
              this.words.impliedSize,
              this.words.bitsPadRight,
              this.words.valuesOf,
            );
        if (kind !== 'wider' && !limit?.whole) {
          if (OTHER_VALUES.has(kind)) this.#other.add(change);
          this.warn(
            kind,
            label,
            `${at}: ${x.type} becomes ${y.type}; ${CHANGE[kind]}${kind === 'time-zone' && /^datetime\b/i.test(x.type) ? OUT_OF_RANGE : ''}`,
            more,
          );
        }
        if (
          limit === undefined &&
          (this.words.isAuto(x.type) !== this.words.isAuto(y.type) ||
            this.words.countingAtRisk?.(x.type, y.type))
        ) {
          this.warn(
            'auto-increment',
            label,
            `${at}: ${x.type} becomes ${y.type}; check what makes the values and where they go on from`,
            more,
          );
        }
      }
      const newly = notNull && !required(before.table, x);
      if (newly && required(table, y) && !limit?.whole) {
        this.warn(
          'set-not-null',
          label,
          `${at}: becoming NOT NULL fails if a row has no value`,
          { name: y.name },
        );
      }
    }
    for (const column of added) {
      if (!required(table, column) || this.#fills(column)) continue;
      if (this.words.numbers?.(table, column)) continue;
      if (
        this.words.isAuto(column.type) &&
        !this.words.computes?.(column.type)
      ) {
        continue;
      }
      this.warn(
        'add-not-null',
        label,
        `${label}.${column.name}: a new NOT NULL column without a default fails or fills in 0 or '' if the table has rows`,
        { name: column.name },
      );
    }
    for (const key of pair.unmade) {
      const name = key.kind === 'primary' ? 'the primary key' : key.name;
      this.warn(
        'key-not-made',
        label,
        `${label}: ${name} (${key.columns.join(', ')}) is not made; a column of it is left as it is`,
        { name: key.name },
      );
    }
    for (const key of addKeys) {
      if (key.kind === 'index') continue;
      const same = !changes.some(
        (one) => this.#other.has(one) && key.columns.includes(one.after.name),
      );
      if (pair.again.has(key) && same) continue;
      const name = key.kind === 'primary' ? 'the primary key' : key.name;
      this.warn(
        'add-unique',
        label,
        `${label}: ${name} (${key.columns.join(', ')}) fails if rows have the same values`,
        { name: key.name },
      );
    }
    this.#run(
      ...this.words.alterTable({
        before: before.table,
        after: table,
        // An earlier column out of its keys may not go on counting.
        kept: pair.removed.map((column) => ({
          ...column,
          name: laterName(column, aside),
        })),
        dropKeys: pair.dropKeys,
        changes,
        added,
        addKeys,
        keptKeys: [...pair.sameKeys, ...pair.renameKeys].map(([, key]) => key),
      }),
    );
    for (const [x, y] of [...pair.sameKeys, ...pair.renameKeys]) {
      if ((x.comment ?? '') === (y.comment ?? '')) continue;
      const { text, apart } = this.words.commentKey(table, y, x);
      if (!apart) {
        this.#run(text);
        continue;
      }
      const name = y.kind === 'primary' ? 'PRIMARY' : y.name;
      this.warn(
        'key-comment',
        label,
        `${label}: only the comment of the index ${name} changes; ${this.dialect} makes the index anew for it`,
        { name },
      );
      this.#comment(text);
    }
  }

  #dropColumns(pair: TablePair, aside: readonly Aside[]): void {
    const { label, table } = pair.after;
    // A computed column holds the columns it reads.
    const computed = ({ type }: DdlColumn) =>
      Number(/^\s*as\b|\bas\s*\(/i.test(type));
    const removed = [...pair.removed].sort((x, y) => computed(y) - computed(x));
    for (const column of removed) {
      const name = laterName(column, aside);
      this.warn(
        'drop-column',
        label,
        `${label}.${name} is not in the model any more; dropping it loses its data`,
        { name },
      );
      if (
        required(pair.before.table, column) &&
        !this.#fills(column) &&
        !(this.words.keepsCounting && this.words.isAuto(column.type))
      ) {
        this.warn(
          'kept-not-null',
          label,
          `${label}.${name} is NOT NULL without a default; until it is dropped, new rows need a value`,
          { name },
        );
      }
      this.#comment(this.words.dropColumn(table, { ...column, name }));
    }
    const rest = { kept: [], dropKeys: [], changes: [], addKeys: [] };
    for (const column of pair.waiting) {
      this.words
        .alterTable({
          before: table,
          after: table,
          ...rest,
          keptKeys: [],
          added: [column],
        })
        .forEach((text) => this.#comment(text));
    }
  }

  /** The removed tables, and before them the foreign keys between them. */
  #dropTables(
    removed: readonly AlterTable[],
    aside: readonly Aside[],
    foreignKeys: readonly DdlForeignKey[],
  ): void {
    const now = new Map<string, { label: string; at: Place }>(
      removed.map(({ key, label, table }) => [
        key,
        {
          label,
          at: aside.find(({ from }) => placeKey(from) === key)?.to ?? table,
        },
      ]),
    );
    for (const key of foreignKeys) {
      const table = now.get(placeKey(key.table));
      if (table === undefined || !now.has(placeKey(key.references))) continue;
      this.#comment(this.words.dropForeignKey(table.at, key.name));
    }
    for (const { label, at } of now.values()) {
      this.warn(
        'drop-table',
        label,
        `${label} is not in the model any more; dropping it loses its data`,
      );
      this.#comment(`DROP TABLE ${this.words.qualified(at)}`);
    }
  }

  /**
   * Which foreign keys go, come and get a new name. One that stays the same
   * still goes and comes back (`again`) when a key it stands on is dropped
   * or a column of it changes its type.
   */
  #foreignKeys(
    before: AlterSide,
    after: AlterSide,
    laterOf: ReadonlyMap<string, TablePair>,
  ): Links {
    const { words } = this;
    const gone = new Set(
      before.tables.map(({ key }) => key).filter((key) => !laterOf.has(key)),
    );
    const textOf = (key: DdlForeignKey, moved: boolean) => {
      // A removed table is not the later one that takes its name.
      const place = (at: DdlForeignKey['table']) => {
        const key = placeKey(at);
        if (!moved) return key;
        return gone.has(key)
          ? `removed ${key}`
          : (laterOf.get(key)?.after.key ?? key);
      };
      const names = (at: DdlForeignKey['table'], list: readonly string[]) =>
        moved
          ? list.map((name) => {
              const pair = laterOf.get(placeKey(at));
              return pair ? (pair.later.get(name) ?? [name]) : name;
            })
          : list;
      return JSON.stringify([
        place(key.table),
        names(key.table, key.columns),
        place(key.references),
        names(key.references, key.referencedColumns),
        words.action(key.onDelete),
        words.action(key.onUpdate),
      ]);
    };
    const same = new Map<DdlForeignKey, DdlForeignKey>();
    const free = [...before.foreignKeys];
    for (const key of after.foreignKeys) {
      const text = textOf(key, false);
      const fits = free.filter((one) => textOf(one, true) === text);
      const found = fits.find(({ name }) => name === key.name) ?? fits[0];
      if (found === undefined) continue;
      same.set(found, key);
      free.splice(free.indexOf(found), 1);
    }

    const disturbed = (key: DdlForeignKey): boolean => {
      const child = laterOf.get(placeKey(key.table));
      const parent = laterOf.get(placeKey(key.references));
      const cut = (pair: TablePair | undefined, columns: readonly string[]) =>
        pair?.dropKeys.some((one) =>
          one.columns.some((name) => columns.includes(name)),
        ) ?? false;
      const changed = (
        pair: TablePair | undefined,
        columns: readonly string[],
      ) =>
        pair?.changes.some(
          ({ before: { name }, holds }) => holds && columns.includes(name),
        ) ?? false;
      return (
        cut(parent, key.referencedColumns) ||
        (words.childIndex && cut(child, key.columns)) ||
        changed(child, key.columns) ||
        changed(parent, key.referencedColumns)
      );
    };
    // MySQL: the names of foreign keys are one group in a database, and
    // those named after their table change with its name.
    const nameOf = (key: DdlForeignKey) =>
      this.#key({ ...placeOf(key.table), name: key.name });
    const names = new Set(after.foreignKeys.map(nameOf));
    if (words.linkNamesInSchema) {
      for (const { table } of after.tables) {
        names.add(this.#key(table));
        for (const { kind, name } of keysOf(table)) {
          if (!words.keyNamesInSchema(kind)) continue;
          names.add(this.#key({ ...placeOf(table), name }));
        }
      }
    }
    // A removed table stays for a while, and its cascades with the new ones
    // may make a second path.
    const paths = ddlDialects[this.dialect].singleCascadePath
      ? new CascadePaths()
      : undefined;
    const laterKey = (key: DdlForeignKey['table']) =>
      laterOf.get(placeKey(key))?.after.key ?? `removed ${placeKey(key)}`;
    for (const key of paths ? after.foreignKeys : []) {
      paths!.add(placeKey(key.table), placeKey(key.references), key);
    }
    const second = new Set(
      before.foreignKeys.filter(
        (key) =>
          paths !== undefined &&
          !laterOf.has(placeKey(key.table)) &&
          !paths.add(laterKey(key.table), laterKey(key.references), key),
      ),
    );
    const tableNames = new Set(
      after.tables.map(({ table }) => this.#key(table)),
    );
    const inTheWay = (key: DdlForeignKey): boolean => {
      if (words.renamesForeignKey) return false;
      const pair = laterOf.get(placeKey(key.table));
      if (words.linkNamesInSchema) {
        // One of a table that moves takes its name to the other schema.
        return pair === undefined
          ? names.has(nameOf(key)) || second.has(key)
          : words.schemaOf(key.table.schema) !==
              words.schemaOf(pair.after.table.schema);
      }
      const renamed =
        pair === undefined
          ? tableNames.has(this.#key(key.table))
          : pair.after.table.name !== key.table.name;
      const own = `${key.table.name}_ibfk_`.toLowerCase();
      return (
        (pair === undefined && names.has(nameOf(key))) ||
        (renamed && key.name.toLowerCase().startsWith(own))
      );
    };
    const implicit = words.implicitIndexes(before);
    const going = new Set(
      before.foreignKeys.filter((key) => {
        const kept = same.get(key);
        if (kept === undefined) {
          // A removed table's own goes with it, unless it stands in the way.
          return (
            laterOf.has(placeKey(key.table)) || disturbed(key) || inTheWay(key)
          );
        }
        return (
          disturbed(key) ||
          inTheWay(key) ||
          (kept.name !== key.name && !words.renamesForeignKey)
        );
      }),
    );
    // An index the DBMS made for one that goes may hold up another.
    for (const key of before.foreignKeys) {
      const { owner } = implicit.get(key) ?? {};
      if (owner === undefined) continue;
      if (going.has(owner) && !going.has(key)) going.add(key);
    }
    const kept = new Set(
      [...same].filter(([key]) => !going.has(key)).map(([, key]) => key),
    );
    const again = new Set(same.values());
    return {
      drop: before.foreignKeys
        .filter((key) => going.has(key))
        // Those that stand on another's index first.
        .sort(
          (x, y) =>
            Number(implicit.get(x)?.owner === x) -
            Number(implicit.get(y)?.owner === y),
        )
        .map((key) => ({
          key,
          implicit: implicit.get(key)?.owner === key,
          again: same.has(key),
        })),
      add: after.foreignKeys
        .filter((key) => !kept.has(key))
        .map((key) => ({ key, again: again.has(key) })),
      rename: [...same].filter(([x, y]) => kept.has(y) && x.name !== y.name),
    };
  }
}

type Place = { schema?: string; name: string };

const placeOf = ({ schema, name }: Place): Place =>
  schema === undefined || schema === '' ? { name } : { schema, name };

/** What takes another name until it is dropped. */
interface Aside {
  from: Place;
  to: Place;
}

const laterName = ({ name }: DdlColumn, aside: readonly Aside[]): string =>
  aside.find(({ from }) => from.name === name)?.to.name ?? name;

interface Links {
  drop: { key: DdlForeignKey; implicit: boolean; again: boolean }[];
  add: { key: DdlForeignKey; again: boolean }[];
  rename: [DdlForeignKey, DdlForeignKey][];
}

function pairOf(
  before: AlterTable,
  after: AlterTable,
  words: AlterWords,
  /** By its later name, a column that stays as it is for another's sake. */
  stays: ReadonlyMap<string, AlterLimit> = new Map(),
): TablePair {
  const {
    pairs: columns,
    removed,
    added,
  } = paired(
    before.table.columns,
    after.table.columns,
    ({ name }, side) =>
      (side === 'before' ? before : after).ids.get(name) ?? '',
    ({ name }) => name,
  );
  const later = new Map(columns.map(([x, y]) => [x.name, y.name]));
  const { oneInTable } = words;
  const stuck =
    oneInTable !== undefined &&
    (removed.some(({ type }) => oneInTable(type)) ||
      columns.some(
        ([x, y]) => oneInTable(x.type) && words.limit(x, y)?.whole === true,
      ));
  const limitOf = (x: DdlColumn, y: DdlColumn): AlterLimit | undefined => {
    const own = words.limit(x, y);
    if (own?.whole) return own;
    if (stuck && oneInTable(y.type) && !oneInTable(x.type)) {
      return {
        reason:
          'a table has one column of that type, and another is there still',
        whole: true,
      };
    }
    return stays.get(y.name) ?? own;
  };
  const pair: TablePair = {
    before,
    after,
    columns,
    added,
    removed,
    later,
    dropKeys: [],
    addKeys: [],
    renameKeys: [],
    sameKeys: [],
    again: new Set(),
    unmade: [],
    waiting: [],
    stuck,
    changes: columns.flatMap(([x, y]) => {
      const type = words.typeKey(x.type) !== words.typeKey(y.type);
      const { ownNotNull } = words;
      const notNull =
        required(before.table, x) !== required(after.table, y) ||
        (ownNotNull !== undefined && ownNotNull(x) !== ownNotNull(y));
      const limit = type || notNull ? limitOf(x, y) : undefined;
      const change: ColumnChange = {
        before: x,
        after: y,
        type,
        default: words.defaultKey(x) !== words.defaultKey(y),
        notNull,
        comment: x.comment !== y.comment,
        holds:
          !limit?.whole && words.holds({ before: x, after: y, type, notNull }),
        ...(limit && { limit }),
      };
      return change.type || change.default || change.notNull || change.comment
        ? [change]
        : [];
    }),
  };
  const free = keysOf(before.table, words.mergesKeys);
  for (const key of keysOf(after.table, words.mergesKeys)) {
    const fits = free.filter(
      (one) =>
        one.kind === key.kind &&
        sameList(
          one.columns.map((name) => later.get(name) ?? ''),
          key.columns,
        ),
    );
    const found = fits.find(({ name }) => name === key.name) ?? fits[0];
    if (found === undefined) {
      const fits = key.columns.every((name) => {
        const left = pair.changes.find((one) => one.after.name === name);
        return (
          !left?.limit?.whole ||
          (words.keyable?.(left.before, key.kind) ?? true)
        );
      });
      (fits ? pair.addKeys : pair.unmade).push(key);
      continue;
    }
    free.splice(free.indexOf(found), 1);
    (found.name === key.name ? pair.sameKeys : pair.renameKeys).push([
      found,
      key,
    ]);
  }
  pair.dropKeys = free;
  if (words.everyKeyHolds) {
    const held = new Set(
      pair.changes.filter(({ holds }) => holds).map((one) => one.before.name),
    );
    const stays = ([x, y]: [AlterKey, AlterKey]) => {
      if (!x.columns.some((name) => held.has(name))) return true;
      pair.dropKeys.push(x);
      pair.addKeys.push(y);
      pair.again.add(y);
      return false;
    };
    pair.sameKeys = pair.sameKeys.filter(stays);
    pair.renameKeys = pair.renameKeys.filter(stays);
  }
  return pair;
}

/** The column as it is after the draft: one that was left has its earlier type. */
const columnNow = (
  pairs: readonly TablePair[],
  table: DdlForeignKey['table'],
  name: string,
): ColumnChange | undefined =>
  pairs
    .find(({ after: { key } }) => key === placeKey(table))
    ?.changes.find(({ after }) => after.name === name);

/**
 * The pairs of tables. A column that stays as it is keeps those that a foreign
 * key joins with it: the two must have one type.
 */
function pairsOf(
  tables: readonly (readonly [AlterTable, AlterTable])[],
  foreignKeys: readonly DdlForeignKey[],
  words: AlterWords,
): TablePair[] {
  const stays = tables.map(() => new Map<string, AlterLimit>());
  for (;;) {
    const pairs = tables.map(([x, y], at) => pairOf(x, y, words, stays[at]));
    let more = false;
    for (const {
      table,
      columns,
      references,
      referencedColumns,
    } of foreignKeys) {
      columns.forEach((name, at) => {
        const child = { table, name };
        const parent = { table: references, name: referencedColumns[at]! };
        for (const [one, other] of [
          [child, parent],
          [parent, child],
        ] as const) {
          const left = columnNow(pairs, one.table, one.name);
          const goes = columnNow(pairs, other.table, other.name);
          if (!left?.limit?.whole || !goes?.type || goes.limit?.whole) continue;
          const bare = (column: DdlColumn) => bareOf(words, column.type);
          if (bare(goes.before) === bare(goes.after)) continue;
          if (bare(left.before) !== bare(goes.before)) continue;
          const pair = pairs.findIndex(({ changes }) => changes.includes(goes));
          stays[pair]!.set(other.name, {
            reason: `a foreign key joins it with ${labelOf(one.table)}.${one.name}, which stays as it is`,
            whole: true,
          });
          more = true;
        }
      });
    }
    if (!more) return pairs;
  }
}

/** Whether the foreign key can be made, with the columns that were left as they are. */
function joins(
  key: DdlForeignKey,
  pairs: readonly TablePair[],
  words: AlterWords,
): boolean {
  const parent = pairs.find(
    ({ after }) => after.key === placeKey(key.references),
  );
  if (
    parent?.unmade.some(
      ({ columns }) =>
        columns.length === key.referencedColumns.length &&
        columns.every((name) => key.referencedColumns.includes(name)),
    )
  ) {
    return false;
  }
  return key.columns.every((name, at) => {
    const child = columnNow(pairs, key.table, name);
    const other = columnNow(pairs, key.references, key.referencedColumns[at]!);
    if (!child?.limit?.whole && !other?.limit?.whole) return true;
    // Both stay with one type (`pairsOf`), or one of them had another before.
    const typeOf = (one: ColumnChange | undefined) =>
      one && (one.limit?.whole ? one.before.type : one.after.type);
    const [x, y] = [typeOf(child), typeOf(other)];
    const left = child?.limit?.whole ? child : other!;
    // The one that does not change has the type the other should have got.
    return (
      bareOf(words, x ?? left.after.type) ===
      bareOf(words, y ?? left.after.type)
    );
  });
}

/** What two columns of a foreign key must have the same. */
const bareOf = (words: AlterWords, type: string): string =>
  words.linkType?.(type) ?? words.bareType(type);

/** A key's new name another key has now, or whose own a table takes: dropped and made again instead of renamed. */
function keepKeyNames(
  before: AlterSide,
  after: AlterSide,
  pairs: readonly TablePair[],
  words: AlterWords,
): void {
  const nameIn = (
    schema: string | undefined,
    table: string,
    { name, kind }: { name: string; kind?: AlterKey['kind'] },
  ) =>
    JSON.stringify([
      kind === undefined || words.keyNamesInSchema(kind)
        ? ['schema', words.schemaOf(schema)]
        : ['table', table],
      words.nameKey(name),
    ]);
  // SQL Server: a key's name is one of its table's indexes too.
  const inTable = (table: string, { name }: AlterKey) =>
    JSON.stringify([['table', table], words.nameKey(name)]);
  const taken = new Set(
    before.tables.flatMap(({ table, key }) =>
      keysOf(table).flatMap((one) => [
        nameIn(table.schema, key, one),
        inTable(key, one),
      ]),
    ),
  );
  const tables = new Set(
    after.tables.map(({ table: { schema, name } }) =>
      nameIn(schema, '', { name }),
    ),
  );
  // A table takes its keys along to another schema, where one may be in the way.
  const thereNow = new Set(
    before.tables.map(({ table: { schema, name } }) =>
      nameIn(schema, '', { name }),
    ),
  );
  // Two that come to one schema with a key of the same name.
  const coming = new Map<string, number>();
  for (const { before: from, after: to } of pairs) {
    if (words.schemaOf(from.table.schema) === words.schemaOf(to.table.schema)) {
      continue;
    }
    for (const one of keysOf(from.table)) {
      const at = nameIn(to.table.schema, from.key, one);
      coming.set(at, (coming.get(at) ?? 0) + 1);
    }
  }
  for (const pair of pairs) {
    const { table, key } = pair.before;
    const { schema } = pair.after.table;
    const moves = words.schemaOf(schema) !== words.schemaOf(table.schema);
    const blocked = (one: AlterKey) => {
      const there = nameIn(schema, key, one);
      return (
        moves &&
        words.keyNamesInSchema(one.kind) &&
        (taken.has(there) ||
          (coming.get(there) ?? 0) > 1 ||
          tables.has(there) ||
          thereNow.has(there))
      );
    };
    pair.sameKeys = pair.sameKeys.filter(([x, y]) => {
      if (!blocked(x)) return true;
      pair.dropKeys.push(x);
      pair.addKeys.push(y);
      return false;
    });
    pair.renameKeys = pair.renameKeys.filter(([x, y]) => {
      // MySQL has one name for every primary key: it stays.
      if (x.kind === 'primary' && !words.namesPrimaryKey) {
        pair.sameKeys.push([x, y]);
        return false;
      }
      if (
        !blocked(x) &&
        !blocked(y) &&
        !taken.has(nameIn(table.schema, key, y)) &&
        !taken.has(inTable(key, y)) &&
        !tables.has(nameIn(table.schema, key, x))
      ) {
        return true;
      }
      pair.dropKeys.push(x);
      pair.addKeys.push(y);
      return false;
    });
  }
}

const SIZED = /^([a-z][a-z0-9_ ]*?)\s*(?:\(\s*(\d+)\s*(?:,\s*(\d+)\s*)?\))?$/;
const INTEGERS = [
  ['tinyint'],
  ['smallint', 'int2'],
  ['mediumint'],
  ['int', 'integer', 'int4'],
  ['bigint', 'int8'],
];

const FLOATS = /^(?:float|float4|float8|double|double precision|real)\b/;
const DECIMALS = /^(?:decimal|numeric|dec)\b/;
const DOUBLES = /^(?:double|double precision|float8)\b/;
const SINGLES = /^(?:real|float4|float)\b/;
const MOMENTS = /^(?:timestamp|timestamptz|datetime)\b/i;
/** MySQL's `timestamp` is one instant too, and its `datetime` is not. */
const kindOfMoment = (type: string) =>
  /^timestamptz\b|with time zone/i.test(type)
    ? 'zoned'
    : /^datetime\b/i.test(type)
      ? 'datetime'
      : 'timestamp';

/** Whether a DBMS rounds the values, or drops their time or date, and goes on. */
function losesPart(from: string, to: string): boolean {
  const [x, y] = [from.trim().toLowerCase(), to.trim().toLowerCase()];
  const name = SIZED.exec(y.replace(/\s+(?:unsigned|zerofill)\b/g, ''))?.[1];
  const whole = INTEGERS.some((names) => name && names.includes(name));
  if (FLOATS.test(x)) {
    return whole || DECIMALS.test(y) || (DOUBLES.test(x) && SINGLES.test(y));
  }
  // More digits than one holds.
  if (/^(?:bigint|int8)\b/.test(x)) return FLOATS.test(y);
  if (/^(?:int|integer|int4)\b/.test(x)) return SINGLES.test(y);
  if (DECIMALS.test(x)) {
    // One written with no scale has none, but for PostgreSQL's bare `numeric`.
    const none = /\(\s*\d+\s*(?:,\s*0+\s*)?\)/.test(x);
    return FLOATS.test(y) || (whole && !none);
  }
  return MOMENTS.test(x) && /^(?:date|time|timetz)\b/.test(y);
}

/** MySQL's `timestamp` holds fewer years than its `datetime`. */
const OUT_OF_RANGE = '; one outside 1970 to 2038 fails';

/** What a change of type may do to the values there. */
const CHANGE = {
  'length-reduced': 'a longer value fails or is cut',
  'values-cut': 'values are rounded or lose a part, with no error',
  'time-zone': "values are read or written in the session's time zone",
  'zeros-added': 'values get zeros on the right, with no error',
  'needs-empty': 'it fails if a row has a value in the column',
  'now-computed': 'it is computed from now on, and the values there are lost',
  'computed-anew':
    'its values are computed anew; one that does not fit fails when it is read',
  converted:
    'values are converted, some change or lose a part with no error, and one that does not convert fails',
  'type-changed': 'a value that does not convert fails',
} as const;

/** Changes of type after which two rows may have the same value, or a child another than its parent. */
const OTHER_VALUES: ReadonlySet<string> = new Set([
  'values-cut',
  'time-zone',
  'converted',
  'computed-anew',
  'now-computed',
] satisfies (keyof typeof CHANGE)[]);

/** How safe a change of type is for the values there. */
function typeChange(
  before: string,
  after: string,
  implied: ReadonlyMap<string, readonly [number, number]>,
  bitsPadRight: boolean,
  valuesOf: AlterWords['valuesOf'],
): 'wider' | keyof typeof CHANGE {
  const own = valuesOf?.(before, after);
  if (own !== undefined) return own as 'wider' | keyof typeof CHANGE;
  const unsigned = /\s+(?:unsigned|zerofill)\b/gi;
  const both = /\bunsigned\b/i.test(before) && /\bunsigned\b/i.test(after);
  const [from, to] = both
    ? [before.replace(unsigned, ''), after.replace(unsigned, '')]
    : [before, after];
  if (from.trim().toLowerCase() === to.trim().toLowerCase()) return 'wider';
  const x = SIZED.exec(from.trim().toLowerCase());
  const y = SIZED.exec(to.trim().toLowerCase());
  if (losesPart(from, to)) return 'values-cut';
  if (
    MOMENTS.test(from) &&
    MOMENTS.test(to) &&
    kindOfMoment(from) !== kindOfMoment(to)
  ) {
    return 'time-zone';
  }
  if (!x || !y) return 'type-changed';
  const rank = (name: string) =>
    INTEGERS.findIndex((names) => names.includes(name));
  if (rank(x[1]!) >= 0 && rank(y[1]!) >= 0) {
    return rank(y[1]!) >= rank(x[1]!) ? 'wider' : 'length-reduced';
  }
  const texts = ['text', 'longtext'];
  if (x[1] === 'varchar' && texts.includes(y[1]!)) return 'wider';
  if (texts.includes(x[1]!) && y[1] === 'varchar') return 'length-reduced';
  if (x[1] !== y[1]) return 'type-changed';
  const sizeOf = (one: RegExpExecArray) =>
    one[2] === undefined
      ? implied.get(one[1]!)
      : ([Number(one[2]), Number(one[3] ?? 0)] as const);
  const was = sizeOf(x);
  const now = sizeOf(y);
  // No size, and none the DBMS takes for it, is as wide as it goes.
  if (was === undefined) return now === undefined ? 'wider' : 'length-reduced';
  if (now === undefined) return 'wider';
  return now[0] - now[1] >= was[0] - was[1] && now[1] >= was[1]
    ? bitsPadRight && x[1] === 'bit' && now[0] > was[0]
      ? 'zeros-added'
      : 'wider'
    : 'length-reduced';
}

/** A comment ends at a line's end. */
const oneLine = (text: string): string =>
  text.replace(/[\r\n\u2028\u2029]+/g, ' ');
