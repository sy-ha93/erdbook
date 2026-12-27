import { randomBytes } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import sqlserver from 'mssql';
import mysql from 'mysql2/promise';
import oracledb from 'oracledb';
import pg from 'pg';
import { expect } from 'vitest';

/**
 * The password of the throwaway test servers. `docker-compose.test.yml`
 * and the CI job `db` give the same one.
 */
export const TEST_PASSWORD = 'erdbook-test';

/** The administrator address of PostgreSQL (FR-13): the variable or the compose port. */
export const postgresUrl = (): string =>
  process.env.ERDBOOK_TEST_POSTGRES_URL ??
  `postgres://postgres:${TEST_PASSWORD}@localhost:55432/postgres`;

/** The administrator address of MySQL (FR-13): the variable or the compose port. */
export const mysqlUrl = (): string =>
  process.env.ERDBOOK_TEST_MYSQL_URL ??
  `mysql://root:${TEST_PASSWORD}@localhost:53306/`;

/** SQL Server asks for capitals, small letters and digits in one password. */
export const SQLSERVER_PASSWORD = 'Erdbook-test-1';

/** The administrator address of SQL Server: the variable or the compose port. */
export const sqlserverUrl = (): string =>
  process.env.ERDBOOK_TEST_SQLSERVER_URL ??
  `mssql://sa:${SQLSERVER_PASSWORD}@localhost:51433/master`;

/** The administrator address of Oracle: the variable or the compose port. */
export const oracleUrl = (): string =>
  process.env.ERDBOOK_TEST_ORACLE_URL ??
  `oracle://system:${TEST_PASSWORD}@localhost:51521/FREEPDB1`;

/** The limit of one connection attempt. */
export const CONNECT_TIMEOUT_MS = 2_000;
/** How long to keep trying the administrator connection. */
export const WAIT_MS = 30_000;
const RETRY_MS = 1_000;

/** `url` with its password hidden, for messages. */
export function withoutPassword(url: string): string {
  try {
    const parsed = new URL(url);
    if (parsed.password !== '') parsed.password = '***';
    return parsed.toString();
  } catch {
    return '(an address that is not a URL)';
  }
}

const describeError = (error: unknown): string =>
  error instanceof Error
    ? error.message || error.name || String(error)
    : String(error);

/**
 * `connect()` until it succeeds, a second after each failure, for at most
 * `WAIT_MS` of elapsed time; then fails with the last error and `url`
 * without its password. `connect` closes what a failed attempt opened.
 */
export async function waitFor<T>(
  url: string,
  connect: () => Promise<T>,
): Promise<T> {
  const start = performance.now();
  for (;;) {
    try {
      return await connect();
    } catch (error) {
      const elapsed = performance.now() - start;
      if (elapsed >= WAIT_MS) {
        throw new Error(
          `Cannot connect to ${withoutPassword(url)} in ${Math.round(elapsed / 1000)} s: ${describeError(error)}`,
          { cause: error },
        );
      }
      await sleep(RETRY_MS);
    }
  }
}

type Step = () => Promise<unknown>;

/**
 * What a test file opened and created, written down on the line that
 * opened or created it, and undone in the order of FR-13: the work
 * connections, then the databases, then the administrator connection.
 */
export class Ledger {
  readonly #work: Step[] = [];
  readonly #databases: Step[] = [];
  readonly #admin: Step[] = [];
  /** The names of the databases created, in order, for the record. */
  readonly databases: string[] = [];

  work(close: Step): void {
    this.#work.push(close);
  }

  database(name: string, drop: Step): void {
    this.databases.push(name);
    this.#databases.push(drop);
  }

  admin(close: Step): void {
    this.#admin.push(close);
  }

  /**
   * Undoes everything written down so far, once each. Goes on after a
   * step fails and throws the first failure at the end.
   */
  async clean(): Promise<void> {
    const failures: unknown[] = [];
    for (const steps of [this.#work, this.#databases, this.#admin]) {
      for (let step = steps.shift(); step; step = steps.shift()) {
        try {
          await step();
        } catch (error) {
          failures.push(error);
        }
      }
    }
    if (failures.length > 0) throw failures[0];
  }
}

/** `erdbook_<12 hex digits>` and its hex. */
function newDatabaseName(): { hex: string; name: string } {
  const hex = randomBytes(6).toString('hex');
  return { hex, name: `erdbook_${hex}` };
}

/** Runs `setUp`; when it throws, cleans `ledger` and throws the same. */
async function cleaningOnFailure<T>(
  ledger: Ledger,
  setUp: () => Promise<T>,
): Promise<T> {
  try {
    return await setUp();
  } catch (error) {
    await ledger.clean().catch(() => undefined);
    throw error;
  }
}

/** A test file's PostgreSQL database and the connection to it. */
export interface PostgresSession {
  hex: string;
  database: string;
  /** Connected to `database`. */
  client: pg.Client;
}

async function connectPostgres(url: string): Promise<pg.Client> {
  const client = new pg.Client({
    connectionString: url,
    connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
  });
  // A failed connection still emits errors later; keep them from
  // crashing the process.
  client.on('error', () => undefined);
  try {
    await client.connect();
    return client;
  } catch (error) {
    await client.end().catch(() => undefined);
    throw error;
  }
}

/**
 * Waits for PostgreSQL, creates the file's database, connects to it and
 * checks the server settings of FR-13. Prints `version()`. Everything is
 * written in `ledger`; when a step fails, `ledger` is cleaned first.
 */
export function openPostgres(ledger: Ledger): Promise<PostgresSession> {
  return cleaningOnFailure(ledger, async () => {
    const url = postgresUrl();
    const admin = await waitFor(url, () => connectPostgres(url));
    ledger.admin(() => admin.end());
    const { hex, name } = newDatabaseName();
    await admin.query(`CREATE DATABASE ${name}`);
    ledger.database(name, () =>
      admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`),
    );
    console.log(`postgresql database: ${name}`);
    const workUrl = new URL(url);
    workUrl.pathname = `/${name}`;
    const client = await connectPostgres(workUrl.toString());
    ledger.work(() => client.end());

    const version = await client.query<{ version: string }>('SELECT version()');
    console.log(`postgresql version(): ${version.rows[0]!.version}`);
    const settings = await client.query<{ name: string; setting: string }>(
      `SELECT name, setting FROM pg_settings
       WHERE name IN ('server_version', 'server_encoding',
         'standard_conforming_strings', 'client_encoding')
       ORDER BY name`,
    );
    const by = Object.fromEntries(
      settings.rows.map((row) => [row.name, row.setting]),
    );
    expect(by.server_version).toMatch(/^17\./);
    expect(by.server_encoding).toBe('UTF8');
    expect(by.standard_conforming_strings).toBe('on');
    expect(by.client_encoding).toBe('UTF8');
    return { hex, database: name, client };
  });
}

/** A test file's MySQL databases and the connection to the first. */
export interface MysqlSession {
  hex: string;
  database: string;
  /** `erdbook_<hex>_linked`, created with `database`. */
  linked: string;
  /** Connected to `database`, several statements to a query. */
  client: mysql.Connection;
}

async function connectMysql(
  url: string,
  database?: string,
): Promise<mysql.Connection> {
  const connection = await mysql.createConnection({
    uri: url,
    database,
    connectTimeout: CONNECT_TIMEOUT_MS,
    charset: 'utf8mb4',
    multipleStatements: true,
  });
  connection.on('error', () => undefined);
  return connection;
}

/**
 * Waits for MySQL, creates the file's database and its `_linked`
 * database, connects to the first and checks the server settings of
 * FR-13. Prints `version()` and `@@lower_case_table_names`. Everything is
 * written in `ledger`; when a step fails, `ledger` is cleaned first.
 */
export function openMysql(ledger: Ledger): Promise<MysqlSession> {
  return cleaningOnFailure(ledger, async () => {
    const url = mysqlUrl();
    const admin = await waitFor(url, () => connectMysql(url));
    ledger.admin(() => admin.end());
    const { hex, name } = newDatabaseName();
    const linked = `${name}_linked`;
    for (const database of [name, linked]) {
      await admin.query(`CREATE DATABASE ${database}`);
      ledger.database(database, () =>
        admin.query(`DROP DATABASE IF EXISTS ${database}`),
      );
      console.log(`mysql database: ${database}`);
    }
    const client = await connectMysql(url, name);
    ledger.work(() => client.end());

    const [rows] = await client.query<mysql.RowDataPacket[]>(
      `SELECT version() AS version,
         @@lower_case_table_names AS lowerCase,
         @@default_storage_engine AS engine,
         @@character_set_database AS charset,
         @@sql_mode AS sqlMode`,
    );
    const row = rows[0]!;
    console.log(`mysql version(): ${row.version}`);
    console.log(`mysql @@lower_case_table_names: ${row.lowerCase}`);
    expect(row.version).toMatch(/^8\.4\./);
    expect(row.engine).toBe('InnoDB');
    expect(row.charset).toBe('utf8mb4');
    const modes = String(row.sqlMode).split(',');
    expect(modes).not.toContain('NO_BACKSLASH_ESCAPES');
    expect(modes).not.toContain('ANSI_QUOTES');
    return { hex, database: name, linked, client };
  });
}

/** A test file's SQL Server database and the one connection to it. */
export interface SqlserverSession {
  hex: string;
  database: string;
  /** Runs one batch on the one connection and gives its last rows. */
  batch<T = unknown>(text: string): Promise<T[]>;
}

async function connectSqlserver(
  url: string,
  database: string,
): Promise<sqlserver.ConnectionPool> {
  const { hostname, port, username, password } = new URL(url);
  const pool = new sqlserver.ConnectionPool({
    server: hostname,
    port: Number(port || 1433),
    user: decodeURIComponent(username),
    password: decodeURIComponent(password),
    database,
    connectionTimeout: CONNECT_TIMEOUT_MS,
    requestTimeout: 60_000,
    // The throwaway server has a certificate of its own making.
    options: { encrypt: false, trustServerCertificate: true },
    pool: { min: 1, max: 1 },
  });
  pool.on('error', () => undefined);
  try {
    return await pool.connect();
  } catch (error) {
    await pool.close().catch(() => undefined);
    throw error;
  }
}

/**
 * Waits for SQL Server, creates the file's database, connects to it and
 * prints its version. Everything is written in `ledger`; when a step fails,
 * `ledger` is cleaned first.
 */
export function openSqlserver(ledger: Ledger): Promise<SqlserverSession> {
  return cleaningOnFailure(ledger, async () => {
    const url = sqlserverUrl();
    const admin = await waitFor(url, () => connectSqlserver(url, 'master'));
    ledger.admin(() => admin.close());
    const { hex, name } = newDatabaseName();
    await admin.request().batch(`CREATE DATABASE ${name}`);
    ledger.database(name, () =>
      admin
        .request()
        .batch(
          `ALTER DATABASE ${name} SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE ${name}`,
        ),
    );
    console.log(`sqlserver database: ${name}`);
    const pool = await connectSqlserver(url, name);
    ledger.work(() => pool.close());
    const batch = async <T>(text: string): Promise<T[]> =>
      ((await pool.request().batch<T>(text)).recordset ?? []) as T[];
    const [server] = await batch<{ version: string; collation: string }>(
      `SELECT CAST(SERVERPROPERTY('ProductVersion') AS nvarchar(40)) AS version,
         CAST(DATABASEPROPERTYEX(DB_NAME(), 'Collation') AS nvarchar(80)) AS collation`,
    );
    console.log(`sqlserver ProductVersion: ${server!.version}`);
    expect(server!.version).toMatch(/^16\./);
    expect(server!.collation).toMatch(/_CI_AS$/);
    return { hex, database: name, batch };
  });
}

/** A test file's Oracle user, whose schema is its database, and the connection to it. */
export interface OracleSession {
  hex: string;
  /** The user: `erdbook_<hex>`, in small letters. */
  database: string;
  /** Runs one statement and gives its rows. */
  query<T = unknown>(text: string): Promise<T[]>;
  /** Runs every statement of a script, each ended by `;` at a line's end. */
  script(text: string): Promise<void>;
  /** Runs one statement as the administrator. */
  admin(text: string): Promise<void>;
}

/** The statements of a script: a `;` at a line's end out of quotes ends one. */
export function oracleStatements(text: string): string[] {
  const pieces =
    text.match(/(?:'[^']*'|"[^"]*"|--[^\n]*\n|;(?!\n|$)|[^'";-]|-)+(?:;|$)/g) ??
    [];
  return pieces
    .map((one) =>
      one
        .replace(/^(?:\s*--[^\n]*\n)+/, '')
        .replace(/;$/, '')
        .trim(),
    )
    .filter((one) => one !== '');
}

async function connectOracle(
  url: string,
  user?: string,
): Promise<oracledb.Connection> {
  const { hostname, port, username, password, pathname } = new URL(url);
  return oracledb.getConnection({
    user: user === undefined ? decodeURIComponent(username) : `"${user}"`,
    password: user === undefined ? decodeURIComponent(password) : TEST_PASSWORD,
    connectString: `${hostname}:${port || 1521}${pathname}`,
    transportConnectTimeout: CONNECT_TIMEOUT_MS / 1000,
  });
}

/**
 * Waits for Oracle, creates the file's user, connects as it and prints the
 * version. Everything is written in `ledger`; when a step fails, `ledger`
 * is cleaned first.
 */
export function openOracle(ledger: Ledger): Promise<OracleSession> {
  return cleaningOnFailure(ledger, async () => {
    const url = oracleUrl();
    const admin = await waitFor(url, () => connectOracle(url));
    ledger.admin(() => admin.close());
    const { hex, name } = newDatabaseName();
    await admin.execute(
      `CREATE USER "${name}" IDENTIFIED BY "${TEST_PASSWORD}"`,
    );
    // Every user the test made, its own and `erdbook_<hex>_…`.
    ledger.database(name, async () => {
      const { rows = [] } = await admin.execute<[string]>(
        `SELECT username FROM all_users WHERE username LIKE '${name}%' ORDER BY username DESC`,
      );
      for (const [user] of rows) {
        await admin.execute(`DROP USER "${user}" CASCADE`);
      }
    });
    await admin.execute(`GRANT DBA, UNLIMITED TABLESPACE TO "${name}"`);
    console.log(`oracle user: ${name}`);
    const client = await connectOracle(url, name);
    ledger.work(() => client.close());
    const query = async <T>(text: string): Promise<T[]> =>
      ((
        await client.execute(text, [], {
          outFormat: oracledb.OUT_FORMAT_OBJECT,
          autoCommit: true,
          fetchTypeHandler: ({ dbType }) =>
            dbType === oracledb.DB_TYPE_CLOB
              ? { type: oracledb.STRING }
              : undefined,
        })
      ).rows ?? []) as T[];
    const [server] = await query<{ version: string; charset: string }>(
      `SELECT (SELECT version_full FROM product_component_version FETCH FIRST 1 ROW ONLY) AS "version",
         (SELECT value FROM nls_database_parameters WHERE parameter = 'NLS_CHARACTERSET') AS "charset"
       FROM dual`,
    );
    console.log(`oracle version: ${server!.version}`);
    expect(server!.version).toMatch(/^23\./);
    expect(server!.charset).toBe('AL32UTF8');
    const script = async (text: string) => {
      for (const one of oracleStatements(text)) {
        try {
          await client.execute(one);
        } catch (error) {
          throw new Error(`${describeError(error)}\n${one}`, { cause: error });
        }
      }
    };
    const asAdmin = async (text: string) => {
      await admin.execute(text);
    };
    return { hex, database: name, query, script, admin: asAdmin };
  });
}
