import { logicalTypeOf } from '../ddl-import/type-table.js';
import type { ReadonlyModel } from '../model/types.js';
import { exportPhysical } from './export.js';
import type { DdlDialect } from './types.js';

/** What a database must have before the exported DDL runs in it. */
export interface DdlPrerequisites {
  /** The schemas the tables and foreign keys name, sorted. */
  schemas: string[];
  /** The types that are not the DBMS's own (an enum, a domain), as written, sorted. */
  types: string[];
  /** The statements that make the schemas; `''` with none. */
  sql: string;
}

/** PostgreSQL's own types with no logical type of ours. */
const POSTGRESQL_TYPES = new Set(
  (
    'money inet cidr macaddr macaddr8 bit varbit interval xml point line lseg ' +
    'box path polygon circle tsvector tsquery int4range int8range numrange ' +
    'tsrange tstzrange daterange int4multirange int8multirange nummultirange ' +
    'tsmultirange tstzmultirange datemultirange oid name regclass regtype ' +
    'regproc pg_lsn txid_snapshot pg_snapshot jsonpath'
  ).split(' '),
);

/** A type's name at the start of its text: quoted or bare words with dots. */
const TYPE_NAME =
  /^(?:"(?:[^"]|"")*"|[^\s"([.]+)(?:\.(?:"(?:[^"]|"")*"|[^\s"([.]+))*/;

/** The user-defined type a PostgreSQL type text names, or `undefined` for one of its own. */
function ownType(text: string): string | undefined {
  const trimmed = text.trim();
  const name = TYPE_NAME.exec(trimmed)?.[0];
  if (name === undefined) return undefined;
  const plain = name
    .toLowerCase()
    .replace(/^(?:"pg_catalog"|pg_catalog)\./, '');
  if (POSTGRESQL_TYPES.has(plain)) return undefined;
  const written = trimmed
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/ ?\[.*$/, '');
  return logicalTypeOf(written, 'postgresql').type === undefined
    ? name
    : undefined;
}

/**
 * What the DDL of `exportDdl` leaves to the database (F06: it makes tables,
 * keys and comments only): schemas other than PostgreSQL's `public` and
 * SQL Server's `dbo`, and
 * PostgreSQL types of the user's own. Nothing for a model that does not export.
 */
export function ddlPrerequisites(
  model: ReadonlyModel,
  dialect: DdlDialect,
): DdlPrerequisites {
  const schemas = new Set<string>();
  const types = new Set<string>();
  const postgresql = dialect.id === 'postgresql';
  const sqlserver = dialect.id === 'sqlserver';
  /** The schema every database has. */
  const own = postgresql ? 'public' : sqlserver ? 'dbo' : undefined;
  exportPhysical(model, dialect, ({ tables, foreignKeys }) => {
    const places = [...tables, ...foreignKeys.map((key) => key.references)];
    for (const { schema } of places) {
      if (schema !== undefined && schema !== own) {
        schemas.add(schema);
      }
    }
    if (postgresql) {
      for (const { columns } of tables) {
        for (const { type, mapped } of columns) {
          const made = mapped === undefined ? ownType(type) : undefined;
          if (made !== undefined) types.add(made);
        }
      }
    }
    return '';
  });
  const quoted = (name: string) =>
    dialect.id === 'mysql'
      ? `\`${name.replaceAll('`', '``')}\``
      : `"${name.replaceAll('"', '""')}"`;
  const sorted = [...schemas].sort();
  return {
    schemas: sorted,
    types: [...types].sort(),
    sql: sorted
      .map((name) =>
        sqlserver
          ? // `CREATE SCHEMA` must be a batch of its own.
            `IF SCHEMA_ID(N'${name.replaceAll("'", "''")}') IS NULL EXEC(N'CREATE SCHEMA [${name.replaceAll(']', ']]').replaceAll("'", "''")}]');\n`
          : `CREATE SCHEMA IF NOT EXISTS ${quoted(name)};\n`,
      )
      .join(''),
  };
}
