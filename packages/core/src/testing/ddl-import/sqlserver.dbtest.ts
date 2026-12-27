import { readFileSync } from 'node:fs';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import { ddlDialects } from '../../ddl/dialects/index.js';
import { exportDdl } from '../../ddl/export.js';
import { ddlPrerequisites } from '../../ddl/prerequisites.js';
import { importDdl } from '../../ddl-import/import.js';
import {
  Ledger,
  openSqlserver,
  type SqlserverSession,
} from '../ddl/connect.js';

/**
 * What SQL Server's scripts say, read and written again, makes the same
 * tables in a real server (`docs/specs/ddl-sqlserver-import.md`): the
 * catalog after the script itself is the catalog after its round trip.
 */

const ledger = new Ledger();
let session: SqlserverSession | undefined;

beforeAll(async () => {
  session = await openSqlserver(ledger);
});
afterAll(() => ledger.clean());

const { sqlserver } = ddlDialects;

/** Runs `text` batch by batch, as `sqlcmd` does, leaving out the changes of the database itself. */
async function runScript(text: string): Promise<void> {
  for (const batch of text.split(/^[ \t]*GO[ \t]*\r?$/im)) {
    if (batch.trim() === '' || /^\s*(?:USE|ALTER DATABASE)\s/i.test(batch)) {
      continue;
    }
    await session!.batch(batch);
  }
}

const dropAll = `
DECLARE @sql nvarchar(max) = N'';
SELECT @sql += N'ALTER TABLE ' + QUOTENAME(SCHEMA_NAME(schema_id)) + N'.' + QUOTENAME(OBJECT_NAME(parent_object_id)) + N' DROP CONSTRAINT ' + QUOTENAME(name) + N';' FROM sys.foreign_keys;
SELECT @sql += N'DROP VIEW ' + QUOTENAME(SCHEMA_NAME(schema_id)) + N'.' + QUOTENAME(name) + N';' FROM sys.views;
SELECT @sql += N'DROP TABLE ' + QUOTENAME(SCHEMA_NAME(schema_id)) + N'.' + QUOTENAME(name) + N';' FROM sys.tables;
EXEC(@sql);`;
afterEach(() => session?.batch(dropAll));

const table = `SCHEMA_NAME(t.schema_id) + N'.' + t.name`;

/** Every column, key, foreign key and description of the user's tables, a line each. */
async function catalog(): Promise<string[]> {
  const rows = await session!.batch<{ line: string }>(`
SELECT line FROM (
  SELECT CONCAT(N'column ', ${table}, N'.', c.name, N' ', c.column_id, N' ', TYPE_NAME(c.user_type_id), N'(', c.max_length, N',', c.precision, N',', c.scale, N') null=', c.is_nullable,
    N' identity=', CAST(i.seed_value AS nvarchar(20)), N'/', CAST(i.increment_value AS nvarchar(20)), N' guid=', c.is_rowguidcol,
    N' computed=', k.definition, N'/', k.is_persisted, N' default=', REPLACE(d.definition, N'(N''', N'('''), N' ', c.collation_name) COLLATE DATABASE_DEFAULT AS line
  FROM sys.tables t JOIN sys.columns c ON c.object_id = t.object_id
  LEFT JOIN sys.identity_columns i ON i.object_id = c.object_id AND i.column_id = c.column_id
  LEFT JOIN sys.computed_columns k ON k.object_id = c.object_id AND k.column_id = c.column_id
  LEFT JOIN sys.default_constraints d ON d.object_id = c.default_object_id
  UNION ALL
  SELECT CONCAT(N'index ', ${table}, N' ', x.name, N' pk=', x.is_primary_key, N' unique=', x.is_unique, N' (',
    (SELECT STRING_AGG(c.name, N', ') WITHIN GROUP (ORDER BY xc.key_ordinal) FROM sys.index_columns xc JOIN sys.columns c ON c.object_id = xc.object_id AND c.column_id = xc.column_id
     WHERE xc.object_id = x.object_id AND xc.index_id = x.index_id AND xc.is_included_column = 0), N')') COLLATE DATABASE_DEFAULT
  FROM sys.tables t JOIN sys.indexes x ON x.object_id = t.object_id WHERE x.name IS NOT NULL AND x.has_filter = 0
  UNION ALL
  SELECT CONCAT(N'foreign key ', ${table}, N' ', f.name, N' -> ', OBJECT_SCHEMA_NAME(f.referenced_object_id), N'.', OBJECT_NAME(f.referenced_object_id), N' ', f.delete_referential_action_desc, N' ', f.update_referential_action_desc, N' (',
    (SELECT STRING_AGG(CONCAT(COL_NAME(fc.parent_object_id, fc.parent_column_id), N'=', COL_NAME(fc.referenced_object_id, fc.referenced_column_id)), N', ') WITHIN GROUP (ORDER BY fc.constraint_column_id)
     FROM sys.foreign_key_columns fc WHERE fc.constraint_object_id = f.object_id), N')') COLLATE DATABASE_DEFAULT
  FROM sys.tables t JOIN sys.foreign_keys f ON f.parent_object_id = t.object_id
  UNION ALL
  SELECT CONCAT(N'comment ', ${table}, N' ', p.class, N' ', p.minor_id, N' ', CAST(p.value AS nvarchar(max))) COLLATE DATABASE_DEFAULT
  FROM sys.tables t JOIN sys.extended_properties p ON p.major_id = t.object_id AND p.class = 1 AND p.minor_id > 0
) all_lines`);
  return rows.map(({ line }) => line).sort();
}

function roundTrip(text: string): string {
  const { model, issues } = importDdl(text, 'sqlserver');
  expect(issues.filter(({ code }) => code === 'unparsed-statement')).toEqual(
    [],
  );
  const out = exportDdl(model!, sqlserver);
  expect(out.issues.filter(({ severity }) => severity === 'error')).toEqual([]);
  return `${ddlPrerequisites(model!, sqlserver).sql}\nGO\n${out.text}`;
}

/** What people write by hand: no brackets, few `;`, and options everywhere. */
const HAND = `
CREATE TABLE A (id int identity primary key, code varchar(10) not null constraint UQ_A unique, n int default -1,
  s nvarchar(5) COLLATE Korean_Wansung_CI_AS SPARSE NULL, z as (n * 2), p as n + 1 persisted)
CREATE TABLE b (
  id int not null, a_id int not null constraint FK_b_A foreign key references a(id) on delete cascade on update no action,
  x datetime constraint DF_b_x default getdate(), index ix_x nonclustered (x), index ix_two unique (x, id),
  t [time](0), g uniqueidentifier rowguidcol default newid(), w nvarchar(9) masked with (function = 'default()'),
  f float(24), r real, num numeric(9, 2), m xml, h hierarchyid, sn sysname, dt datetimeoffset(3), bin binary(16),
  constraint PK_b primary key (id, a_id)
)
alter table b drop constraint DF_b_x
alter table b alter column f float not null
alter table a add c1 int null, c2 int not null constraint d default (0) with values
create unique index ux_c on a (c2, c1)
insert into a (code) select 'x'
GO
`;

describe('실제 DB 가져오기: SQL Server', () => {
  test.each([
    [
      'an SSMS script',
      readFileSync(
        new URL('../../ddl-import/fixtures/shop.ssms.sql', import.meta.url),
        'utf8',
      ),
    ],
    ['a hand-written script', HAND],
    [
      'the export of the example',
      readFileSync(
        new URL('../../ddl/golden/shop.sqlserver.sql', import.meta.url),
        'utf8',
      ),
    ],
  ])('%s makes the same tables after its round trip', async (_, text) => {
    await runScript(text);
    const first = await catalog();
    expect(first.length).toBeGreaterThan(10);
    await session!.batch(dropAll);
    expect(await catalog()).toEqual([]);
    await runScript(roundTrip(text));
    const names = (lines: string[]) =>
      // The names the server makes up for keys nobody named, and the default the hand-written script takes off.
      lines.map((line) =>
        line
          .replace(/ PK__\S+/, ' PK')
          .replace(/ A_pk\b/, ' PK')
          .replace(/(b\.x .* default=)\S*/, '$1'),
      );
    expect(names(await catalog()).sort()).toEqual(names(first).sort());
  });
});
