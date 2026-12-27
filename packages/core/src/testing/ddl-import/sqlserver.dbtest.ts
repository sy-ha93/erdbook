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
import { dropAll, sqlserverCatalog } from './sqlserver-catalog.js';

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

const catalog = () => sqlserverCatalog(session!);
afterEach(() => session?.batch(dropAll));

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
