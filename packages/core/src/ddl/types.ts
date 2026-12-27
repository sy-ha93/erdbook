import type { DataType, ReferentialAction } from '../model/types.js';

/** The codes of the problems of an export (F06 FR-08). */
export type DdlIssueCode =
  | 'invalid-model'
  | 'internal'
  | 'no-type'
  | 'unsupported-type'
  | 'type-approximated'
  | 'type-parameter-ignored'
  | 'default-type'
  | 'identity-on-foreign-key'
  | 'nullable-primary-key'
  | 'physical-name-missing'
  | 'no-columns'
  | 'duplicate-name'
  | 'ambiguous-schema'
  | 'identifier-too-long'
  | 'identifier-not-allowed'
  | 'comment-too-long'
  | 'unencodable-text'
  | 'key-column'
  | 'key-type'
  | 'nullable-unique-key'
  | 'index-not-written'
  | 'key-comment-not-written'
  | 'default-refused'
  | 'foreign-key-not-written'
  | 'schema-not-written'
  | 'foreign-key-not-physical'
  | 'foreign-key-type'
  | 'set-null-not-null'
  | 'unsupported-action'
  | 'referential-action-limited'
  | 'referential-action-not-expressed'
  | 'many-to-many-unresolved';

/** A problem of an export (F06 FR-08). */
export interface DdlIssue {
  code: DdlIssueCode;
  severity: 'error' | 'warning';
  /** As in `Issue`: relative to the opened folder. */
  file: string;
  /** JSON Pointer inside the file's data; `""` is the whole file. */
  path: string;
  line?: number;
  column?: number;
  /** Not made one line; the CLI escapes it. */
  message: string;
}

/** The answer of `exportDdl` (F06 FR-01). */
export interface DdlExport {
  /** `''` when there is an error. */
  text: string;
  /** Sorted (FR-01). */
  issues: DdlIssue[];
  /** What the text creates; all 0 when there is an error. */
  counts: {
    tables: number;
    columns: number;
    primaryKeys: number;
    uniqueKeys: number;
    indexes: number;
    foreignKeys: number;
  };
}

/** The kinds of name a dialect may put in a name group (FR-02). */
export type DdlNameKind =
  'table' | 'primaryKey' | 'uniqueKey' | 'index' | 'foreignKey';

/** What `mapType` gives for a logical type (FR-02, FR-04). */
export type DdlTypeMapping =
  /** `keyable: false`: no key or index may use it. `note`: the text of `type-approximated`. */
  | { text: string; keyable?: false; note?: string }
  /** The reason of `unsupported-type`. */
  | { unsupported: string };

/** A column of a table (FR-02). */
export interface DdlColumn {
  name: string;
  /** The text that goes into DDL. */
  type: string;
  /** The logical type it was made from; absent for a raw type. */
  mapped?: DataType;
  notNull: boolean;
  default?:
    | { kind: 'string'; value: string }
    | { kind: 'number'; text: string }
    | { kind: 'boolean'; value: boolean }
    | { kind: 'expression'; text: string };
  /** `''`: none, for the logical name says no more than the name. */
  comment: string;
}

/** A key or an index (FR-02). */
export interface DdlKey {
  name: string;
  columns: string[];
  /** Absent: none. */
  comment?: string;
}

/** A table the export creates (FR-02). */
export interface DdlTable {
  schema?: string;
  name: string;
  /** `''`: none, for the logical name says no more than the name. */
  comment: string;
  /** In attribute order. */
  columns: DdlColumn[];
  primaryKey?: DdlKey;
  /** In key list order. */
  uniqueKeys: DdlKey[];
  indexes: DdlKey[];
}

/** A foreign key the export adds after every table (FR-02). */
export interface DdlForeignKey {
  table: { schema?: string; name: string };
  name: string;
  columns: string[];
  references: { schema?: string; name: string };
  referencedColumns: string[];
  /** The text `referentialAction` gave. */
  onDelete?: string;
  onUpdate?: string;
}

/**
 * The DDL grammar of one DBMS (FR-02). The export decides what is a table,
 * a column, a key and a foreign key, their names and their order; the
 * dialect writes them. Names come unquoted; the dialect quotes them and
 * keeps the order it is given.
 */
export interface DdlDialect {
  /** The DBMS key given to `resolveWith`, and written in the header. The format's `dbms` pattern (`^[a-z][a-z0-9]*$`). */
  readonly id: string;
  /** The limit of one identifier: `bytes` in UTF-8, `characters` in code points. */
  readonly identifierLimit: {
    readonly max: number;
    readonly unit: 'bytes' | 'characters';
  };
  /** The limits of a comment, in code points unless `unit` says otherwise; none when absent. */
  readonly commentLimit?: {
    readonly table: number;
    readonly column: number;
    /** None when absent. */
    readonly key?: number;
    readonly unit?: 'utf16' | 'bytes';
  };
  /** The groups of names that must differ. A kind of name in no group is not used by this dialect. */
  readonly nameGroups: readonly {
    readonly within: 'schema' | 'table';
    readonly kinds: readonly DdlNameKind[];
  }[];
  /** The schema the dialect writes for a table that names none: two such names clash for certain. */
  readonly defaultSchema?: string;
  /** A delete or an update may reach a table by one path only: an action that makes a second is written as `NO ACTION`, with a warning. */
  readonly singleCascadePath?: true;
  /** A unique key takes one NULL only: one over a nullable column gets a warning. */
  readonly singleNullInUnique?: true;
  /** A `SET DEFAULT` over a NOT NULL column without a default is refused. */
  readonly setDefaultNeedsDefault?: true;
  /** A second index over the same columns in the same order is refused, a key's own one too: it is left out, with a warning. */
  readonly oneIndexPerColumns?: true;
  /** A key has no comment: one gets a warning. */
  readonly noKeyComment?: true;
  /** A second foreign key from the same columns to the same ones is refused: it is left out, with a warning. */
  readonly oneForeignKeyPerColumns?: true;
  /** A unique key over several columns takes two rows alike with a NULL in them as the same: one with a nullable column gets a warning. */
  readonly partialNullInUnique?: true;
  /** A foreign key is part of its table: `createTable` gets the table's own, and `addForeignKey` is not called. */
  readonly foreignKeysInTable?: true;
  /** A database has no schemas: tables are written without, with a warning. */
  readonly noSchemas?: true;
  /** `comparableType` gives a class of types, so it is asked of mapped types too. */
  readonly comparesClasses?: true;
  /** The key under which two names are the same name in this DBMS. */
  nameKey(name: string): string;
  /** Why the name cannot be used even quoted (FR-06), or `undefined`. */
  identifierProblem(
    name: string,
    kind: 'schema' | 'column' | DdlNameKind,
  ): string | undefined;
  /** One logical type as this DBMS writes it. Only the parameters FR-04 keeps come. */
  mapType(type: DataType): DdlTypeMapping;
  /** Why the server refuses the column's own type: an error. */
  typeProblem?(
    column: DdlColumn,
    primaryKey: DdlKey | undefined,
  ): string | undefined;
  /** Why the server refuses the column's default, or the rows left to it: a warning. Called once the primary key has made its columns NOT NULL. */
  defaultProblem?(column: DdlColumn, primaryKey?: DdlKey): string | undefined;
  /** The raw type to **write** for the column of a migrated attribute (appendix B). `identity`: it looks like it generates values and was kept. */
  foreignKeyType(text: string): { text: string; identity?: true };
  /** The form a raw type takes when the two sides of a foreign key are **compared** (appendix B). Called for the parent too. */
  comparableType(text: string): string;
  /** The text of a referential action; `undefined` when this DBMS cannot do it, `note` when it does less. */
  referentialAction(
    action: ReferentialAction,
    on: 'delete' | 'update',
    selfReference: boolean,
  ): { text: string; note?: string } | undefined;
  /** The statements of one table: `CREATE TABLE` and its indexes and comments. Without the ending `;` and line break. One or more. */
  createTable(
    table: DdlTable,
    foreignKeys?: readonly DdlForeignKey[],
  ): string[];
  /** The statements of one foreign key. Without the ending `;` and line break. One or more. */
  addForeignKey(foreignKey: DdlForeignKey): string[];
}
