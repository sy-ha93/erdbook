import { isBuiltInType, logicalTypeOf } from '../ddl-import/type-table.js';
import { asciiLower } from './dialects/raw-type.js';
import type { ReadonlyModel } from '../model/types.js';
import { exportPhysical } from './export.js';
import type { DdlDialect } from './types.js';

/** What a database must have before the exported DDL runs in it. */
export interface DdlPrerequisites {
  /** The schemas the tables and foreign keys name, sorted. */
  schemas: string[];
  /** The types that are not the DBMS's own (an enum, a domain), as written, sorted. */
  types: string[];
  /** The statements that make the schemas, or let the keys work; `''` with none. */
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

/** The user-defined type a SQL Server type text names; none for a computed column. */
function ownSqlserverType(text: string): string | undefined {
  const name =
    /^\s*((?:\[(?:[^\]]|\]\])*\]|[^\s"([.]+)(?:\.(?:\[(?:[^\]]|\]\])*\]|[^\s"([.]+))*)/.exec(
      text,
    )?.[1];
  if (name === undefined || asciiLower(name) === 'as') return undefined;
  const plain = asciiLower(name).replace(/^(?:\[sys\]|sys)\./, '');
  const first = /^\[(.*)\]$/.exec(plain)?.[1] ?? plain;
  return isBuiltInType(first, 'sqlserver') ||
    logicalTypeOf(plain, 'sqlserver').type !== undefined ||
    // `national` and `double`, whose second word the pattern leaves.
    first === 'national' ||
    first === 'double'
    ? undefined
    : name;
}

/**
 * What the DDL of `exportDdl` leaves to the database (F06: it makes tables,
 * keys and comments only): schemas other than PostgreSQL's `public` and
 * SQL Server's `dbo`, and types of the user's own in those two. Nothing for a model that does not export.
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
  /** Tables of a schema that one with no schema refers to: only its owner lets the user who runs the DDL do so. */
  const grants = new Set<string>();
  let checks = false;
  exportPhysical(model, dialect, ({ tables, foreignKeys }) => {
    checks = dialect.id === 'sqlite' && foreignKeys.length > 0;
    if (dialect.id === 'oracle') {
      for (const { table, references } of foreignKeys) {
        if (table.schema !== undefined || references.schema === undefined) {
          continue;
        }
        grants.add(`"${references.schema}"."${references.name}"`);
      }
    }
    const places = [...tables, ...foreignKeys.map((key) => key.references)];
    for (const { schema } of places) {
      if (schema !== undefined && schema !== own) {
        schemas.add(schema);
      }
    }
    if (postgresql || sqlserver) {
      for (const { columns } of tables) {
        for (const { type, mapped } of columns) {
          if (mapped !== undefined) continue;
          const made = postgresql ? ownType(type) : ownSqlserverType(type);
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
    // Each connection checks foreign keys only when told to.
    sql: (checks ? ['PRAGMA foreign_keys = ON;\n'] : [])
      .concat(
        sorted.map((name) =>
          dialect.id === 'oracle'
            ? // A schema is a user. 19c has no `IF NOT EXISTS`.
              `CREATE USER ${quoted(name)} NO AUTHENTICATION;\nGRANT UNLIMITED TABLESPACE TO ${quoted(name)};\n`
            : sqlserver
              ? // `CREATE SCHEMA` must be a batch of its own.
                `IF SCHEMA_ID(N'${name.replaceAll("'", "''")}') IS NULL EXEC(N'CREATE SCHEMA [${name.replaceAll(']', ']]').replaceAll("'", "''")}]');\n`
              : `CREATE SCHEMA IF NOT EXISTS ${quoted(name)};\n`,
        ),
      )
      .concat(
        [...grants]
          .sort()
          .map(
            (name) =>
              `-- before the foreign keys, by the owner: GRANT REFERENCES ON ${name} TO <user>;\n`,
          ),
      )
      .join(''),
  };
}
