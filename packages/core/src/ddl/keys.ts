import { readText } from '../command/dictionary/read.js';
import { field, indexed } from '../validate/plain.js';
import { checkComment, checkText, type ComparedType } from './columns.js';
import type { CheckedDialect } from './dialect-check.js';
import { checkIdentifier, type NamedObject } from './names.js';
import { physicalNameOf, scopeOf } from './read.js';
import { attributeObject, cite, keyObject } from './text.js';
import type { DdlColumn, DdlIssue, DdlKey, DdlNameKind } from './types.js';

/** What a key needs to know of an attribute of its entity. */
export interface KeyAttribute {
  /** The place in `attributes`. */
  index: number;
  /** Its column; absent when the attribute is logical only. */
  column?: DdlColumn;
  /** `false` when the known type of the column may not be in a key. */
  keyable: boolean;
  /** The attribute's `nullable`. */
  nullable: unknown;
  /** The type a foreign key compares (FR-07); absent without one. */
  compared?: ComparedType;
}

/** The keys of a table (FR-06), and the cells of the keys' attributes read. */
export interface TableKeys {
  primaryKey?: DdlKey;
  uniqueKeys: DdlKey[];
  indexes: DdlKey[];
  /** The keys whose kind of name the dialect uses, in the order of the text (FR-06 3). */
  named: NamedObject[];
  cells: number;
}

const KINDS: ReadonlyMap<unknown, DdlNameKind> = new Map([
  ['primary', 'primaryKey'],
  ['alternate', 'uniqueKey'],
  ['inversion', 'index'],
]);

/** Where the keys are: the entity's file and id, and the table's name. */
export interface KeyPlace {
  file: string;
  entity: string;
  table: string;
}

/**
 * The keys of the entity `data` that are not logical (FR-06), in key list
 * order, with their columns in the key's order: `key-column` for a logical
 * attribute, `key-type` for a column whose type may not be in a key. A
 * primary key makes its columns NOT NULL (FR-05) and warns once for each
 * attribute that allows NULL. A written key name is checked for text DDL
 * cannot hold when the dialect writes that kind of name (a kind in no name
 * group is not used, FR-02).
 */
export function tableKeys(
  dialect: CheckedDialect,
  data: unknown,
  place: KeyPlace,
  attributes: ReadonlyMap<string, KeyAttribute>,
  issues: DdlIssue[],
): TableKeys {
  const used = new Set<DdlNameKind>();
  for (const group of dialect.nameGroups) {
    for (const kind of group.kinds) used.add(kind);
  }
  const out: TableKeys = {
    uniqueKeys: [],
    indexes: [],
    named: [],
    cells: 0,
  };
  const named: Record<DdlNameKind, NamedObject[]> = {
    table: [],
    primaryKey: [],
    uniqueKey: [],
    index: [],
    foreignKey: [],
  };
  const paths = new Map<DdlKey, { path: string; object: string }>();
  const warned = new Set<string>();
  const unique: { path: string; object: string; columns: DdlColumn[] }[] = [];
  for (const [i, key] of indexed(field(data, 'keys'))) {
    if (scopeOf(key, 'both') === 'logical') continue;
    const kind = KINDS.get(field(key, 'kind'));
    if (kind === undefined) continue;
    const id = readText(key, 'id') ?? '';
    const object = keyObject(id, place.entity);
    const written = physicalNameOf(key);
    const name = written ?? `${place.table}_${id}`;
    const at = { file: place.file, path: `/keys/${i}`, object };
    if (used.has(kind)) {
      checkIdentifier(
        dialect,
        name,
        kind,
        written === undefined ? { ...at, made: 'id' } : at,
        issues,
      );
      named[kind].push({ kind, name, ...at });
    }
    if (written !== undefined && used.has(kind)) {
      checkText(
        written,
        {
          file: place.file,
          path: `/keys/${i}/physical/name`,
          object,
          field: 'physical/name',
        },
        issues,
      );
    }
    const columns: string[] = [];
    const held: DdlColumn[] = [];
    for (const [j, attributeId] of indexed(field(key, 'attributes'))) {
      out.cells += 1;
      if (typeof attributeId !== 'string') continue;
      const attribute = attributes.get(attributeId);
      if (attribute === undefined) continue;
      const path = `/keys/${i}/attributes/${j}`;
      const column = attribute.column;
      if (column === undefined) {
        issues.push({
          code: 'key-column',
          severity: 'error',
          file: place.file,
          path,
          message: `${object}: attribute "${cite(attributeId)}" is logical only, so the key has no column for it`,
        });
        continue;
      }
      columns.push(column.name);
      held.push(column);
      if (!attribute.keyable) {
        issues.push({
          code: 'key-type',
          severity: 'error',
          file: place.file,
          path,
          message: `${object}: ${dialect.id} cannot index the type ${column.type} of attribute "${cite(attributeId)}"`,
        });
      }
      if (kind !== 'primaryKey') continue;
      column.notNull = true;
      if (attribute.nullable !== false && !warned.has(attributeId)) {
        warned.add(attributeId);
        issues.push({
          code: 'nullable-primary-key',
          severity: 'warning',
          file: place.file,
          path: `/attributes/${attribute.index}`,
          message: `${attributeObject(attributeId, place.entity)}: in the primary key but allows NULL; exported as NOT NULL`,
        });
      }
    }
    if (
      kind === 'uniqueKey' &&
      (dialect.singleNullInUnique ||
        (dialect.partialNullInUnique && held.length > 1))
    ) {
      unique.push({ path: `/keys/${i}`, object, columns: held });
    }
    const built: DdlKey = { name, columns };
    paths.set(built, { path: `/keys/${i}`, object });
    const comment = readText(field(key, 'physical'), 'comment');
    if (comment !== undefined && dialect.noKeyComment) {
      issues.push({
        code: 'key-comment-not-written',
        severity: 'warning',
        file: place.file,
        path: `/keys/${i}/physical/comment`,
        message: `${object}: ${dialect.id} has no comment for a key or an index; it is not written`,
      });
    } else if (comment !== undefined) {
      built.comment = comment;
      checkComment(
        dialect,
        { text: comment, field: 'physical/comment' },
        'key',
        at,
        issues,
      );
    }
    if (kind === 'primaryKey') out.primaryKey = built;
    else if (kind === 'uniqueKey') out.uniqueKeys.push(built);
    else out.indexes.push(built);
  }
  if (dialect.oneIndexPerColumns) {
    const first = new Map<string, string>();
    /** Whether it is the first over its columns; one that is not is left out. */
    const isFirst = (key: DdlKey, kind: 'uniqueKey' | 'index'): boolean => {
      const columns = JSON.stringify(key.columns);
      const { path, object } = paths.get(key)!;
      const other = first.get(columns);
      // A key with a logical column has an error of its own.
      if (other === undefined || key.columns.length === 0) {
        first.set(columns, object);
        return true;
      }
      named[kind] = named[kind].filter((one) => one.path !== path);
      issues.push({
        code: 'index-not-written',
        severity: 'warning',
        file: place.file,
        path,
        message: `${object}: ${dialect.id} takes one index over the same columns, and ${other} has them; it is not written`,
      });
      return false;
    };
    const { primaryKey } = out;
    if (primaryKey !== undefined) {
      first.set(
        JSON.stringify(primaryKey.columns),
        paths.get(primaryKey)!.object,
      );
    }
    out.uniqueKeys = out.uniqueKeys.filter((key) => isFirst(key, 'uniqueKey'));
    out.indexes = out.indexes.filter((key) => isFirst(key, 'index'));
  }
  // Once the primary key has made its columns NOT NULL.
  for (const { path, object, columns } of unique) {
    const open = columns.filter(({ notNull }) => !notNull);
    if (open.length === 0) continue;
    issues.push({
      code: 'nullable-unique-key',
      severity: 'warning',
      file: place.file,
      path,
      message: `${object}: ${
        dialect.singleNullInUnique
          ? `${dialect.id} takes one row with NULL in a unique key`
          : `${dialect.id} takes one row with the same values and NULL in a unique key of several columns`
      }, and ${open.map(({ name }) => `"${cite(name)}"`).join(', ')} allows NULL`,
    });
  }
  // FR-06 3: in the order of the text, whatever the order of the key list.
  for (const kind of ['primaryKey', 'uniqueKey', 'index'] as const) {
    for (const one of named[kind]) out.named.push(one);
  }
  return out;
}
