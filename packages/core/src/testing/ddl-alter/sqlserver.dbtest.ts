import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import { createEditor } from '../../command/editor.js';
import { ddlAlter } from '../../ddl-alter/alter.js';
import { importDdl } from '../../ddl-import/import.js';
import type { ReadonlyModel } from '../../model/types.js';
import {
  Ledger,
  openSqlserver,
  type SqlserverSession,
} from '../ddl/connect.js';
import { dropAll, sqlserverCatalog } from '../ddl-import/sqlserver-catalog.js';
import { alterText, ddlOf, versions } from './cases.js';

/**
 * `docs/specs/ddl-sqlserver-alter.md`: a SQL Server database of the earlier
 * version after the draft is the database of the later version.
 */

const ledger = new Ledger();
let session: SqlserverSession;

beforeAll(async () => {
  session = await openSqlserver(ledger);
});
afterEach(() => session.batch(dropAll));
afterAll(() => ledger.clean());

const run = async (text: string) => {
  try {
    await session.batch(text);
  } catch (error) {
    throw new Error(`${String(error)}\n${text}`, { cause: error });
  }
};

const schemasOf = (model: ReadonlyModel) => [
  ...new Set(model.entities.flatMap(({ data }) => data.physical?.schema ?? [])),
];

async function becomes(
  before: ReadonlyModel,
  after: ReadonlyModel,
): Promise<void> {
  const schemas = [...new Set([...schemasOf(before), ...schemasOf(after)])];
  const prepare = async () => {
    await session.batch(dropAll);
    for (const name of schemas) {
      if (name !== 'dbo') await run(`CREATE SCHEMA [${name}]`);
    }
  };
  await prepare();
  await run(ddlOf(before, 'sqlserver'));
  const text = alterText(before, after, 'sqlserver');
  await run(text);
  const altered = await sqlserverCatalog(session, false);
  await prepare();
  await run(ddlOf(after, 'sqlserver'));
  expect(altered, text).toEqual(await sqlserverCatalog(session, false));
}

const read = (text: string): ReadonlyModel => {
  const { model, issues } = importDdl(text, 'sqlserver', {
    subjectAreas: false,
  });
  if (!model) throw new Error(JSON.stringify(issues));
  return model;
};

const changed = (model: ReadonlyModel, commands: readonly unknown[]) => {
  const result = createEditor(model).execute({ type: 'batch', commands });
  if (!result.ok) throw new Error(result.message);
  return result.model;
};
const table = (id: string, physical: object) => ({
  type: 'entity.update',
  id,
  set: { physical },
});
const key = (entity: string, id: string, physical: object) => ({
  type: 'key.update',
  entity,
  id,
  set: { physical },
});

/** Two scripts: tables and columns pair by their names. */
const PAIRS: readonly [string, string, string][] = [
  [
    'types under a default, a key, an index and a foreign key',
    `CREATE TABLE p (id int NOT NULL CONSTRAINT p_pk PRIMARY KEY, code varchar(10) NOT NULL DEFAULT 'x' CONSTRAINT p_uq UNIQUE)
     CREATE TABLE c (id int IDENTITY(1,1) CONSTRAINT c_pk PRIMARY KEY, p_id int NULL CONSTRAINT c_fk REFERENCES p (id) ON DELETE CASCADE, d datetime2 DEFAULT getdate())
     CREATE INDEX c_ix ON c (p_id, d)
     EXEC sp_addextendedproperty 'MS_Description', 'kept', 'SCHEMA', 'dbo', 'TABLE', 'c', 'INDEX', 'c_ix'`,
    `CREATE TABLE p (id bigint NOT NULL CONSTRAINT p_pk PRIMARY KEY, code nvarchar(20) NULL CONSTRAINT p_uq UNIQUE)
     CREATE TABLE c (id bigint IDENTITY(1,1) CONSTRAINT c_pk PRIMARY KEY, p_id bigint NOT NULL CONSTRAINT c_fk REFERENCES p (id) ON DELETE CASCADE, d date DEFAULT '2026-01-01')
     CREATE INDEX c_ix ON c (p_id, d)
     EXEC sp_addextendedproperty 'MS_Description', 'kept', 'SCHEMA', 'dbo', 'TABLE', 'c', 'INDEX', 'c_ix'`,
  ],
  [
    'defaults come, change and go, and new columns are filled',
    `CREATE TABLE t (a int DEFAULT 1, b int, c varchar(9) DEFAULT 'x', gone int NOT NULL DEFAULT 5)`,
    `CREATE TABLE t (a int, b int DEFAULT 2, c varchar(9) DEFAULT 'it''s', d int NOT NULL DEFAULT 3, e int DEFAULT 4)`,
  ],
  [
    'computed columns, ROWGUIDCOL, SPARSE and collations',
    `CREATE TABLE t (a int, b int, c AS a + 1, d AS a * 2 PERSISTED, g uniqueidentifier ROWGUIDCOL, s nvarchar(9) COLLATE Korean_Wansung_CI_AS, z int, r rowversion)
     CREATE INDEX t_d ON t (d)`,
    `CREATE TABLE t (a int, b int, c AS a + 2, d AS a * 3 PERSISTED NOT NULL, g uniqueidentifier, s nvarchar(9) COLLATE Latin1_General_CS_AS NOT NULL, z int SPARSE, h uniqueidentifier ROWGUIDCOL, n AS b + 1, r rowversion)
     CREATE INDEX t_d ON t (d)`,
  ],
  [
    'comments come, change and go',
    `CREATE TABLE t (a int, b int, c int); CREATE INDEX i ON t (a); CREATE INDEX j ON t (b)
     EXEC sp_addextendedproperty 'MS_Description', 'one', 'SCHEMA', 'dbo', 'TABLE', 't'
     EXEC sp_addextendedproperty 'MS_Description', 'two', 'SCHEMA', 'dbo', 'TABLE', 't', 'COLUMN', 'a'
     EXEC sp_addextendedproperty 'MS_Description', 'three', 'SCHEMA', 'dbo', 'TABLE', 't', 'INDEX', 'i'`,
    `CREATE TABLE t (a int, b int, c int); CREATE INDEX i ON t (a); CREATE INDEX j ON t (b)
     EXEC sp_addextendedproperty 'MS_Description', 'it''s one', 'SCHEMA', 'dbo', 'TABLE', 't'
     EXEC sp_addextendedproperty 'MS_Description', 'four', 'SCHEMA', 'dbo', 'TABLE', 't', 'COLUMN', 'b'
     EXEC sp_addextendedproperty 'MS_Description', 'five', 'SCHEMA', 'dbo', 'TABLE', 't', 'INDEX', 'j'`,
  ],
  [
    'a removed table’s cascade does not make a second path',
    `CREATE TABLE a (id int CONSTRAINT a_pk PRIMARY KEY); CREATE TABLE b (id int CONSTRAINT b_pk PRIMARY KEY, a_id int)
     CREATE TABLE old (x int CONSTRAINT o1 REFERENCES a (id) ON DELETE CASCADE, y int CONSTRAINT o2 REFERENCES b (id) ON DELETE CASCADE)`,
    `CREATE TABLE a (id int CONSTRAINT a_pk PRIMARY KEY); CREATE TABLE b (id int CONSTRAINT b_pk PRIMARY KEY, a_id int CONSTRAINT ab REFERENCES a (id) ON DELETE CASCADE)`,
  ],
  [
    'a name goes from a removed table’s constraints to others',
    `CREATE TABLE p (id int CONSTRAINT p_pk PRIMARY KEY)
     CREATE TABLE old (x int CONSTRAINT one PRIMARY KEY, y int CONSTRAINT two REFERENCES p (id), z int CONSTRAINT three UNIQUE)
     CREATE INDEX same ON old (z); CREATE TABLE t (a int, b int NOT NULL)`,
    `CREATE TABLE p (id int CONSTRAINT p_pk PRIMARY KEY); CREATE TABLE three (q int)
     CREATE TABLE t (a int CONSTRAINT one REFERENCES p (id), b int NOT NULL CONSTRAINT two PRIMARY KEY); CREATE INDEX same ON t (a)`,
  ],
  [
    'names with brackets, quotes and dots',
    `CREATE TABLE [a.b]]c'd] ([x.y]]'z] int DEFAULT 1, k int); CREATE INDEX [i.]]'] ON [a.b]]c'd] (k)`,
    `CREATE TABLE [a.b]]c'd] ([x.y]]'z] bigint DEFAULT 2, k bigint); CREATE INDEX [i.]]'] ON [a.b]]c'd] (k)`,
  ],
  [
    'computed columns that read a column of the draft',
    `CREATE TABLE t (a int, gone int)`,
    `CREATE TABLE t (a int, [b'c] int, c AS a + [b'c], d AS a * [b'c] PERSISTED); CREATE INDEX i ON t (d)`,
  ],
  [
    'an index and the primary key pass their names on',
    `CREATE TABLE t (a int CONSTRAINT one PRIMARY KEY, b int, c int CONSTRAINT four UNIQUE); CREATE INDEX two ON t (b)`,
    `CREATE TABLE t (a int CONSTRAINT two PRIMARY KEY, b int, c int CONSTRAINT three UNIQUE); CREATE INDEX four ON t (b)`,
  ],
  [
    'removed computed columns go before what they read',
    `CREATE TABLE t (a int, b int, c AS b + 1, d AS b + 2)`,
    `CREATE TABLE t (a int)`,
  ],
  [
    'every type a number, a text and a moment become',
    `CREATE TABLE t (a int, b int, c int, d nvarchar(50), e nvarchar(50), f datetime2, g datetime, h date, i decimal(9,2), j float, k varbinary(9), l uniqueidentifier)`,
    `CREATE TABLE t (a decimal(18,4), b nvarchar(20), c bit, d date, e uniqueidentifier, f date, g datetime2(3), h datetime, i int, j real, k varbinary(max), l varchar(40))`,
  ],
];

describe('ALTER 초안: SQL Server', () => {
  test.each(PAIRS)('%s, there and back', async (_, from, to) => {
    const [a, b] = [read(from), read(to)];
    await becomes(a, b);
    // SQL Server cannot go back where a column was computed or binary.
    const back = ddlAlter(b, a, 'sqlserver').warnings;
    if (!back.some(({ code }) => code === 'not-altered')) await becomes(b, a);
  });

  const TWO = `CREATE TABLE [a].[t] (x int NOT NULL CONSTRAINT t_pk PRIMARY KEY, y int CONSTRAINT t_uq UNIQUE)
    CREATE TABLE [b].[u] (x int NOT NULL CONSTRAINT u_pk PRIMARY KEY, y int CONSTRAINT t_uq UNIQUE, z int CONSTRAINT u_t REFERENCES [a].[t] (x))
    CREATE INDEX ix ON [a].[t] (y); CREATE INDEX ix ON [b].[u] (z)
    EXEC sp_addextendedproperty 'MS_Description', 'of t', 'SCHEMA', 'a', 'TABLE', 't', 'COLUMN', 'x'`;
  test.each<[string, unknown[]]>([
    [
      'a table changes its name, schema and both',
      [table('t', { name: 'moved', schema: 'b' }), table('u', { name: 'v' })],
    ],
    [
      'two tables change names and schemas with each other',
      [
        table('t', { name: 'tmp', schema: 'b' }),
        table('u', { name: 't', schema: 'a' }),
        table('t', { name: 'u', schema: 'b' }),
      ],
    ],
    ['a table comes to dbo', [table('t', { name: 't' })]],
    [
      'keys, an index and a foreign key change names',
      [
        key('t', 'pk', { name: 'uq' }),
        key('t', 'uq', { name: 't_pk' }),
        key('t', 'ix', { name: 'other', comment: 'new' }),
        {
          type: 'relationship.update',
          id: read(TWO).relationships[0]!.data.id,
          set: { physical: { name: 'link' } },
        },
      ],
    ],
    [
      'only the case of names changes',
      [
        table('t', { name: 'T', schema: 'a' }),
        {
          type: 'attribute.update',
          entity: 't',
          id: 'x',
          set: { physical: { name: 'X' } },
        },
      ],
    ],
  ])('%s', async (_, commands) => {
    const before = read(TWO);
    const after = changed(before, commands);
    await becomes(before, after);
    await becomes(after, before);
  });

  test('the draft as it is keeps every row, a removed column too', async () => {
    const before =
      read(`CREATE TABLE customer (id int NOT NULL CONSTRAINT customer_pk PRIMARY KEY, grade varchar(10), memo varchar(20) NOT NULL DEFAULT 'm')
      CREATE TABLE orders (id int IDENTITY CONSTRAINT orders_pk PRIMARY KEY, customer_id int NOT NULL CONSTRAINT orders_fk REFERENCES customer (id), note varchar(50))`);
    const after = changed(before, [
      table('orders', { name: 'purchase' }),
      {
        type: 'attribute.update',
        entity: 'customer',
        id: 'id',
        set: { type: { base: 'decimal', precision: 18, scale: 0 } },
        unset: ['physical.types'],
      },
      { type: 'attribute.delete', entity: 'customer', id: 'memo' },
      {
        type: 'attribute.create',
        entity: 'customer',
        name: 'point',
        dataType: { base: 'integer' },
        default: 7,
        physical: { name: 'point' },
      },
    ]);
    await run(ddlOf(before, 'sqlserver'));
    await run(`INSERT customer (id, grade) VALUES (1, 'A'), (2, NULL);
      INSERT orders (customer_id, note) VALUES (1, 'first'), (2, 'second')`);
    await run(ddlAlter(before, after, 'sqlserver').text);
    await run(
      `INSERT customer (id) VALUES (3); INSERT purchase (customer_id) VALUES (3)`,
    );
    expect(
      await session.batch(
        `SELECT p.id, p.note, c.memo, c.point FROM purchase p JOIN customer c ON c.id = p.customer_id ORDER BY p.id`,
      ),
    ).toEqual([
      { id: 1, note: 'first', memo: 'm', point: 7 },
      { id: 2, note: 'second', memo: 'm', point: 7 },
      { id: 3, note: null, memo: 'm', point: 7 },
    ]);
  });

  test('a draft that fails changes nothing', async () => {
    const before = read(
      `CREATE TABLE t (a nvarchar(9), CONSTRAINT x UNIQUE (a)); CREATE TABLE u (b int)`,
    );
    const after = changed(before, [
      table('u', { name: 'v' }),
      {
        type: 'attribute.update',
        entity: 't',
        id: 'a',
        set: { type: { base: 'string', length: 3 } },
        unset: ['physical.types'],
      },
    ]);
    await run(ddlOf(before, 'sqlserver'));
    await run(`INSERT t VALUES (N'too long')`);
    const was = await sqlserverCatalog(session);
    await expect(
      session.batch(ddlAlter(before, after, 'sqlserver').text),
    ).rejects.toThrow(/truncated/);
    expect(await sqlserverCatalog(session)).toEqual(was);
    expect(await session.batch('SELECT @@TRANCOUNT AS n')).toEqual([{ n: 0 }]);
  });

  test('what SQL Server cannot alter is left, and the rest is done', async () => {
    const before = read(
      `CREATE TABLE t (id int NOT NULL CONSTRAINT t_pk PRIMARY KEY, n int IDENTITY, d int, c AS d + 1, v int)`,
    );
    const after = read(
      `CREATE TABLE t (id int IDENTITY CONSTRAINT t_pk PRIMARY KEY, n bigint, d date, c int, v int NOT NULL, w int)`,
    );
    const { text, warnings } = ddlAlter(before, after, 'sqlserver');
    expect(
      warnings
        .filter(({ code }) => code === 'not-altered')
        .map(({ name }) => name),
    ).toEqual(['id', 'n', 'd', 'c']);
    await run(ddlOf(before, 'sqlserver'));
    await run(text);
    expect(
      (await sqlserverCatalog(session)).filter((line) => / [vwn] /.test(line)),
    ).toHaveLength(0);
    const lines = (await sqlserverCatalog(session)).join('\n');
    expect(lines).toMatch(/dbo\.t\.v .*null=0/);
    expect(lines).toMatch(/dbo\.t\.n .*bigint.*identity=1/);
    expect(lines).toMatch(/dbo\.t\.w /);
  });

  test.each<[string, string, string, string[]]>([
    [
      'an IDENTITY key that cannot become text keeps its child',
      `CREATE TABLE p (id int IDENTITY CONSTRAINT p_pk PRIMARY KEY)
       CREATE TABLE c (p_id int CONSTRAINT c_fk REFERENCES p (id), v int)
       CREATE TABLE d (p_id int, q int CONSTRAINT d_uq UNIQUE)`,
      `CREATE TABLE p (id varchar(20) NOT NULL CONSTRAINT p_pk PRIMARY KEY)
       CREATE TABLE c (p_id varchar(20) CONSTRAINT c_fk REFERENCES p (id), v bigint)
       CREATE TABLE d (p_id bigint, q int CONSTRAINT d_uq UNIQUE)`,
      ['not-altered', 'not-altered'],
    ],
    [
      'a masked child keeps its parent',
      `CREATE TABLE p (id int NOT NULL CONSTRAINT p_pk PRIMARY KEY)
       CREATE TABLE c (p_id int MASKED WITH (FUNCTION = 'default()') NULL CONSTRAINT c_fk REFERENCES p (id))`,
      `CREATE TABLE p (id bigint NOT NULL CONSTRAINT p_pk PRIMARY KEY)
       CREATE TABLE c (p_id bigint MASKED WITH (FUNCTION = 'default()') NULL CONSTRAINT c_fk REFERENCES p (id))`,
      ['not-altered', 'not-altered'],
    ],
    [
      'no new keys on what stays',
      `CREATE TABLE t (id int NULL, x xml, v int); CREATE TABLE c (t_id int)`,
      `CREATE TABLE t (id uniqueidentifier NOT NULL CONSTRAINT t_pk PRIMARY KEY, x int, v bigint)
       CREATE INDEX t_x ON t (x); CREATE TABLE c (t_id uniqueidentifier CONSTRAINT c_fk REFERENCES t (id))`,
      [
        'not-altered',
        'not-altered',
        'not-altered',
        'key-not-made',
        'key-not-made',
        'key-not-made',
      ],
    ],
    [
      'IDENTITY and defaults',
      `CREATE TABLE t (a int IDENTITY, b int); CREATE TABLE u (a int NOT NULL DEFAULT 7, b int)`,
      `CREATE TABLE t (a int NOT NULL DEFAULT 0, b int); CREATE TABLE u (a bigint IDENTITY, b int)`,
      ['not-altered', 'not-altered'],
    ],
    [
      'the key of one IDENTITY goes to another',
      `CREATE TABLE t (a int IDENTITY CONSTRAINT t_pk PRIMARY KEY, b int)`,
      `CREATE TABLE t (n int IDENTITY CONSTRAINT t_pk PRIMARY KEY, b int)`,
      ['not-altered', 'add-not-null', 'add-unique', 'drop-column'],
    ],
  ])('what cannot be altered fails nothing: %s', async (_, from, to, codes) => {
    const [before, after] = [read(from), read(to)];
    const { text, warnings } = ddlAlter(before, after, 'sqlserver');
    expect(warnings.map(({ code }) => code)).toEqual(codes);
    await run(ddlOf(before, 'sqlserver'));
    await run(text);
    if (from.includes('DEFAULT 7')) {
      // The default that was there goes on.
      await run('INSERT u (b) VALUES (1)');
      expect(await session.batch('SELECT a FROM u')).toMatchObject([
        { a: expect.anything() as unknown },
      ]);
    }
  });

  test.each(Array.from({ length: 8 }, (_, n) => n + 1))(
    'seed %i, there and back',
    async (seed) => {
      const { before, after } = versions('sqlserver', seed);
      await becomes(before, after);
      await becomes(after, before);
    },
  );
});
