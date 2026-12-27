import type { ddlDialects } from '../ddl/dialects/index.js';
import type { DdlIssue } from '../ddl/types.js';

/** The dialects an `ALTER` is drafted for. */
export type DdlAlterDialect = keyof typeof ddlDialects;

/** What a person must look at before running the draft. */
export type AlterWarningCode =
  /** Its `DROP` is written as a comment. */
  | 'drop-table'
  | 'drop-column'
  /** A removed column stays until its `DROP` runs, and new rows need a value for it. */
  | 'kept-not-null'
  /** Fails, or fills in values, when the table has rows. */
  | 'add-not-null'
  /** Fails when a row has NULL. */
  | 'set-not-null'
  /** Fails, or cuts, when a value is longer. */
  | 'length-reduced'
  /** Values are rounded or lose a part, and nothing fails. */
  | 'values-cut'
  /** Values are read or written in the session's time zone. */
  | 'time-zone'
  /** Values become longer: zeros are added on the right. */
  | 'zeros-added'
  /** Values are converted, some with a loss and no error, or it fails. */
  | 'converted'
  /** A virtual column computes other values, or into a smaller type: one that does not fit fails when read. */
  | 'computed-anew'
  /** A stored column becomes a computed one: the values there are lost. */
  | 'now-computed'
  /** Fails when the column has any value. */
  | 'needs-empty'
  /** Values are converted, or it fails. */
  | 'type-changed'
  /** Fails when rows have the same values. */
  | 'add-unique'
  /** Fails when a row has no parent. */
  | 'add-foreign-key'
  /** Only the comment of a key changes, and the DBMS makes the index anew for it: written as a comment. */
  | 'key-comment'
  /** The DBMS cannot alter the column that way: it is left as it is. */
  | 'not-altered'
  /** A key or foreign key is not made: a column of it was left as it is. */
  | 'key-not-made'
  /** The DBMS moves no table to another schema: a new, empty one is made there. */
  | 'table-not-moved'
  /** SQLite alters no column or key: a new table takes the rows, and what the model does not know of the earlier goes. */
  | 'table-remade'
  /** Only comments or names of constraints change, which SQLite keeps in the table's text: they stay as they are. */
  | 'text-only'
  /** SQLite: a removed table stays with a foreign key to columns that are no key any more, and changes of the parent's rows fail. */
  | 'parent-key-gone'
  /** What makes the values is not written in full. */
  | 'auto-increment'
  /** Another table or column takes a removed one's name: that one is `to` until it is dropped. */
  | 'name-in-use'
  /** A schema or a type the database must have first. */
  | 'prerequisite';

export interface AlterWarning {
  code: AlterWarningCode;
  /** The table under its later name (`schema.name`); `''` for a prerequisite. */
  table: string;
  /** The column, key or prerequisite. */
  name?: string;
  from?: string;
  to?: string;
  message: string;
}

export interface DdlAlter {
  /** `''` when either side has an error. */
  text: string;
  /** Statements to run; the commented ones are not counted. */
  statements: number;
  /** Statements written as comments. */
  commented: number;
  warnings: AlterWarning[];
  /** The problems of exporting each side; errors leave `text` empty. */
  issues: { before: DdlIssue[]; after: DdlIssue[] };
}
