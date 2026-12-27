import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { ddlDialects } from '../ddl/dialects/index.js';
import { exportDdl } from '../ddl/export.js';
import { ddlPrerequisites } from '../ddl/prerequisites.js';
import { importDdl } from './import.js';
import { splitStatements } from './statements.js';

/** Reading SQL Server's DDL (`docs/specs/ddl-sqlserver-import.md`). */

const read = (path: string) =>
  readFileSync(new URL(path, import.meta.url), 'utf8');
const { sqlserver } = ddlDialects;

const run = (text: string) => {
  const result = importDdl(text, 'sqlserver', { subjectAreas: false });
  return {
    ...result,
    lines: result.issues.map(
      ({ line, column, message, code }) =>
        `${line}:${column} ${message} [${code}]`,
    ),
  };
};
const exported = (text: string) => {
  const { model, lines } = run(text);
  expect(lines).toEqual([]);
  return exportDdl(model!, sqlserver).text;
};
const attribute = (definition: string) => {
  const { model, lines } = run(`CREATE TABLE t (c ${definition})`);
  expect(lines, definition).toEqual([]);
  return model!.entities[0]!.data.attributes[0]!;
};
const kinds = (text: string) =>
  [...splitStatements(text, 'sqlserver')].map((one) =>
    one.type === 'read'
      ? one.read
      : one.type === 'unsupported'
        ? one.label
        : one.type,
  );

describe('왕복', () => {
  test('the exported DDL of the example comes back byte for byte', () => {
    const golden = read('../ddl/golden/shop.sqlserver.sql');
    const { model, lines, counts } = run(golden);
    expect(lines).toEqual([]);
    expect(counts).toMatchObject({ entities: 10, relationships: 12 });
    expect(
      exportDdl(
        {
          ...model!,
          manifest: {
            ...model!.manifest!,
            data: { ...model!.manifest!.data, id: 'shop' },
          },
        },
        sqlserver,
      ).text,
    ).toBe(golden);
  });

  test('a second trip of an SSMS script changes nothing', () => {
    const first = exportDdl(
      run(read('./fixtures/shop.ssms.sql')).model!,
      sqlserver,
    );
    expect(first.issues).toEqual([]);
    const again = run(first.text);
    expect(again.lines).toEqual([]);
    expect(exportDdl(again.model!, sqlserver).text).toBe(first.text);
  });
});

describe('SSMS의 스크립트', () => {
  const { model, lines, counts } = run(read('./fixtures/shop.ssms.sql'));
  const customer = model!.entities.find(({ data }) => data.id === 'customer')!;

  test('what is not imported is told, and nothing is unread', () => {
    expect(lines).toEqual([
      '7:1 CREATE TYPE is not imported [unsupported-statement]',
      '47:2 key "PK_Order" of table "sales.Order": NONCLUSTERED is not imported [option-ignored]',
      '53:1 CREATE VIEW is not imported [unsupported-statement]',
      '56:1 CREATE PROCEDURE is not imported [unsupported-statement]',
      '63:1 key "IX_Order_OrderedAt" of table "sales.Order": CLUSTERED is not imported [option-ignored]',
      '63:1 key "IX_Order_OrderedAt" of table "sales.Order": DESC is not imported [option-ignored]',
      '68:1 key "IX_Order_Customer" of table "sales.Order": INCLUDE is not imported [option-ignored]',
      '75:1 key "UX_Customer_Email" of table "Customer": not imported: it has a WHERE clause [index-skipped]',
      '105:47 table "Customer": a CHECK constraint is not imported [constraint-ignored]',
      '115:208 the description of "CK_Customer_Balance" of table "Customer" is not imported: it is not a key or an index of the table [option-ignored]',
    ]);
    expect(counts.statements.unparsed).toBe(0);
    expect(counts).toMatchObject({ entities: 2, relationships: 2 });
  });

  test('names, comments, types and defaults', () => {
    expect(customer.data.name).toBe('고객');
    // `dbo` is the schema of a table that names none.
    expect(customer.data.physical).toEqual({ name: 'Customer' });
    expect(
      Object.fromEntries(
        customer.data.attributes.map(({ physical, type, default: value }) => [
          physical!.name,
          [physical!.types?.sqlserver, type?.base, value],
        ]),
      ),
    ).toEqual({
      CustomerId: ['int IDENTITY(1,1)', 'integer', undefined],
      Name: [undefined, 'string', undefined],
      Email: ['varchar(320)', 'string', undefined],
      Phone: ['[dbo].[Phone]', undefined, undefined],
      Balance: [undefined, 'decimal', 0],
      IsActive: [undefined, 'boolean', true],
      RowId: [
        'uniqueidentifier ROWGUIDCOL',
        'uuid',
        { expression: 'newsequentialid()' },
      ],
      Memo: [undefined, 'string', undefined],
      CreatedAt: [undefined, 'datetime', { expression: 'sysutcdatetime()' }],
      UpdatedAt: ['datetime', 'datetime', undefined],
      Version: ['timestamp', 'binary', undefined],
      Label: [
        "AS (([Name]+N' / ')+isnull([Email],'')) PERSISTED",
        undefined,
        undefined,
      ],
    });
    expect(
      model!.entities
        .find(({ data }) => data.id === 'order')!
        .data.keys!.find(({ id }) => id === 'ix_order_customer')!.physical,
    ).toEqual({ comment: '주문의 고객별 조회', name: 'IX_Order_Customer' });
  });

  test('a type a script makes is needed first', () => {
    expect(ddlPrerequisites(model!, sqlserver)).toMatchObject({
      schemas: ['sales'],
      types: ['[dbo].[Phone]'],
    });
  });
});

describe('문장 나누기', () => {
  test.each([
    ['CREATE TABLE a (b int)\nGO\nCREATE TABLE c (d int)', 2],
    ['CREATE TABLE a (b int)\r\n  go 3 -- twice\r\nCREATE TABLE c (d int)', 2],
    ['CREATE TABLE a (b int) CREATE TABLE c (d int)', 2],
    ['CREATE TABLE a (b int); CREATE TABLE c (d int);', 2],
    ['CREATE TABLE a (b int, -- GO\n [go] int)', 1],
  ])('%j', (text, tables) => {
    expect(kinds(text)).toEqual(Array<string>(tables).fill('create-table'));
  });

  test('a cut statement ends at GO', () => {
    expect(kinds('CREATE TABLE a (b int,\nGO\nCREATE TABLE c (d int)')).toEqual(
      ['create-table', 'create-table'],
    );
    expect(
      run('CREATE TABLE a (b int,\nGO\nCREATE TABLE c (d int)').lines,
    ).toEqual([
      '1:22 CREATE TABLE: unexpected end of statement [unparsed-statement]',
    ]);
  });

  test('a procedure takes its whole batch, the words of actions do not end one', () => {
    expect(
      kinds(
        'CREATE OR ALTER PROC p AS BEGIN; CREATE TABLE x (y int); END\nGO\nDROP TABLE IF EXISTS x',
      ),
    ).toEqual(['CREATE PROC', 'drop-table']);
    expect(
      kinds(
        'ALTER TABLE a ALTER COLUMN b int ALTER TABLE a DROP CONSTRAINT c DROP TABLE a',
      ),
    ).toEqual(['alter-table', 'alter-table', 'drop-table']);
    expect(
      kinds('GRANT CREATE TABLE, SELECT TO x CREATE TABLE a (b int)'),
    ).toEqual(['ignored', 'create-table']);
    expect(
      kinds(
        'CREATE TABLE a (b int REFERENCES c ON DELETE SET NULL ON UPDATE SET DEFAULT)',
      ),
    ).toEqual(['create-table']);
  });

  test('a table made under a check is read', () => {
    const { model, lines } = run(
      "IF NOT EXISTS (SELECT 1 FROM sys.objects)\nBEGIN\nCREATE TABLE a (id int PRIMARY KEY)\nEND\nIF OBJECT_ID('b') IS NOT NULL DROP TABLE b\nCREATE TABLE b (id int)",
    );
    expect(lines).toEqual([]);
    expect(model!.entities).toHaveLength(2);
  });

  test('a temporary table and a rename are told', () => {
    expect(
      run(
        "CREATE TABLE #t (a int)\nCREATE TABLE t (a int)\nEXEC sp_rename 't', 'u'",
      ).lines,
    ).toEqual([
      '1:1 CREATE TABLE of a temporary table is not imported [unsupported-statement]',
      '3:1 sp_rename is not imported [unsupported-statement]',
    ]);
  });
});

describe('컬럼', () => {
  test.each([
    ['nvarchar(50)', { base: 'string', length: 50 }, undefined],
    ['[nvarchar] ( 50 )', { base: 'string', length: 50 }, undefined],
    ['nvarchar(max)', { base: 'string' }, undefined],
    ['nvarchar', { base: 'string', length: 1 }, 'nvarchar'],
    ['varchar(max)', { base: 'string' }, 'varchar(max)'],
    ['varbinary(max)', { base: 'binary' }, undefined],
    [
      'numeric(9, 2)',
      { base: 'decimal', precision: 9, scale: 2 },
      'numeric(9, 2)',
    ],
    ['decimal(9, 2)', { base: 'decimal', precision: 9, scale: 2 }, undefined],
    ['datetime2(0)', { base: 'datetime' }, 'datetime2(0)'],
    ['bit', { base: 'boolean' }, undefined],
    ['bigint', { base: 'integer' }, 'bigint'],
    ['hierarchyid', undefined, 'hierarchyid'],
    ['[timestamp]', { base: 'binary' }, 'timestamp'],
  ])('%s', (text, type, raw) => {
    const made = attribute(text);
    expect(made.type).toEqual(type);
    expect(made.physical?.types?.sqlserver).toBe(raw);
  });

  test.each([
    ['int DEFAULT ((0))', 0],
    ['int DEFAULT ((-1))', -1],
    ['int DEFAULT (1)+(2)', { expression: '(1)+(2)' }],
    ['bit DEFAULT 1', true],
    ["varchar(9) DEFAULT (N'a''b')", "a'b"],
    ["nvarchar(9) DEFAULT 'a\\\nb'", 'ab'],
    ['datetime DEFAULT (getdate())', { expression: 'getdate()' }],
    ['int DEFAULT (NULL)', undefined],
  ])('%s', (text, value) => {
    expect(attribute(text).default).toEqual(value);
  });

  test('the options of a column in any order', () => {
    const { model, lines } = run(
      `CREATE TABLE p (id int IDENTITY PRIMARY KEY NONCLUSTERED WITH FILLFACTOR = 80 ON [PRIMARY]);
CREATE TABLE t (
  a int NOT NULL CONSTRAINT fk FOREIGN KEY REFERENCES dbo.p (id) ON DELETE CASCADE NOT FOR REPLICATION INDEX ix,
  b nvarchar(9) COLLATE Korean_Wansung_CI_AS SPARSE NULL CONSTRAINT df DEFAULT N'x' WITH VALUES,
  c nvarchar(9) MASKED WITH (FUNCTION = 'default()') NOT NULL,
  s datetime2 GENERATED ALWAYS AS ROW START HIDDEN NOT NULL,
  e datetime2 GENERATED ALWAYS AS ROW END NOT NULL,
  PERIOD FOR SYSTEM_TIME (s, e),
  INDEX ux UNIQUE CLUSTERED (b, c)
) WITH (SYSTEM_VERSIONING = ON)`,
    );
    expect(lines).toEqual([
      '1:33 a primary key of table "p": NONCLUSTERED is not imported [option-ignored]',
      '6:15 column "t"."s": GENERATED ALWAYS is not imported [option-ignored]',
      '7:15 column "t"."e": GENERATED ALWAYS is not imported [option-ignored]',
      '8:3 table "t": PERIOD FOR SYSTEM_TIME is not imported [option-ignored]',
      '9:3 key "ux" of table "t": CLUSTERED is not imported [option-ignored]',
      '10:9 table "t": SYSTEM_VERSIONING is not imported [option-ignored]',
    ]);
    const t = model!.entities.find(({ data }) => data.id === 't')!.data;
    expect(
      t.attributes.map(({ physical }) => physical!.types?.sqlserver),
    ).toEqual([
      // As the relationship gives it (F04): the export takes IDENTITY off.
      'int IDENTITY',
      'nvarchar(9) COLLATE Korean_Wansung_CI_AS SPARSE',
      "nvarchar(9) MASKED WITH (FUNCTION = 'default()')",
      undefined,
      undefined,
    ]);
    expect(t.attributes[1]!.default).toBe('x');
    expect(t.keys!.map(({ id, kind }) => [id, kind])).toEqual([
      ['ux', 'alternate'],
      ['ix', 'inversion'],
    ]);
    expect(model!.relationships[0]!.data).toMatchObject({
      referentialIntegrity: { parentDelete: 'cascade' },
    });
  });

  test('ALTER COLUMN keeps the identity and the default, and one ADD holds a list', () => {
    expect(
      exported(
        `CREATE TABLE t (id int IDENTITY(5, 1) NOT NULL, a int DEFAULT 3)
ALTER TABLE t ALTER COLUMN id bigint NOT NULL
ALTER TABLE t ALTER COLUMN a smallint NOT NULL
ALTER TABLE t WITH NOCHECK ADD b int NULL, CONSTRAINT pk PRIMARY KEY (id), CONSTRAINT d DEFAULT (7) FOR b WITH VALUES`,
      ),
    ).toContain(`(
  [id] bigint IDENTITY(5, 1) NOT NULL,
  [a] smallint NOT NULL DEFAULT 3,
  [b] int NULL DEFAULT 7,
  CONSTRAINT [pk] PRIMARY KEY ([id])
)`);
  });
});

describe('설명', () => {
  test('the forms of the call, and what it cannot read', () => {
    const { model, lines } =
      run(`CREATE TABLE s.t (c int, CONSTRAINT k UNIQUE (c))
EXEC sp_addextendedproperty 'MS_Description', '표', 'user', s, 'table', t
EXEC s.sys.sp_updateextendedproperty @level2name = N'C', @level2type = N'column', @level1name = N'T', @level1type = N'TABLE', @level0name = N'S', @level0type = N'SCHEMA', @value = N'칸', @name = N'MS_Description'
EXECUTE sys.sp_addextendedproperty N'MS_Description', N'키', N'SCHEMA', N's', N'TABLE', N't', N'CONSTRAINT', N'k'
DECLARE @v sql_variant SET @v = N'x'
EXEC sp_addextendedproperty N'MS_Description', @v, N'SCHEMA', N's', N'TABLE', N't'
EXEC sp_addextendedproperty N'Other', N'x', N'SCHEMA', N's', N'TABLE', N't'`);
    expect(lines).toEqual([
      '6:48 sp_addextendedproperty: unexpected "@v" [unparsed-statement]',
    ]);
    const { data } = model!.entities[0]!;
    expect(data.name).toBe('표');
    expect(data.attributes[0]!.name).toBe('칸');
    expect(data.keys![0]!.physical).toEqual({ name: 'k', comment: '키' });
  });
});

test('names are compared as the usual collation does', () => {
  const { lines, model } = run(
    'CREATE TABLE [Ä b] (Id int PRIMARY KEY)\nCREATE TABLE c (x int REFERENCES DBO.[ä B] (ID))',
  );
  expect(lines).toEqual([]);
  expect(model!.relationships).toHaveLength(1);
});

test('a computed column goes out as it came', () => {
  expect(
    exported(
      'CREATE TABLE t (a int, b AS (a * 2), c AS a + 1 PERSISTED NOT NULL)',
    ),
  ).toContain('[b] AS (a * 2),\n  [c] AS a + 1 PERSISTED NOT NULL');
});
