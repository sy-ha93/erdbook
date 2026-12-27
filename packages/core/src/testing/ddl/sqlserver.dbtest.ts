import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { compareCodeUnits } from '../../compare.js';
import { ddlDialects } from '../../ddl/dialects/index.js';
import { exportDdl } from '../../ddl/export.js';
import { ddlPrerequisites } from '../../ddl/prerequisites.js';
import type {
  Model,
  ReferentialAction,
  RelationshipData,
} from '../../model/types.js';
import { exampleModel } from '../editing.js';
import { Ledger, openSqlserver, type SqlserverSession } from './connect.js';
import {
  type CatalogColumn,
  type CatalogForeignKey,
  type CatalogKey,
  EXAMPLE_FOREIGN_KEYS,
  EXAMPLE_INDEXES,
  EXAMPLE_UNIQUE_KEYS,
  entityOf,
  exampleColumns,
  examplePrimaryKeys,
  modelColumns,
  modelComments,
  modelPrimaryKeys,
  modelTables,
  sortColumns,
  sortKeys,
  TABLE_MODEL_TYPES,
  tableModelForeignKeys,
} from './expected.js';
import {
  ddlModel,
  migratedFrom,
  primaryKey,
  relationship,
  table,
  typed,
  commentedModel,
} from './models.js';
import { linkedSchemaName, tableModel } from './table-model.js';

const ledger = new Ledger();
let session: SqlserverSession | undefined;

beforeAll(async () => {
  session = await openSqlserver(ledger);
});
afterAll(() => ledger.clean());

const rows = <T>(text: string): Promise<T[]> => session!.batch<T>(text);
const { sqlserver } = ddlDialects;

function ddlOf(model: Model): string {
  const result = exportDdl(model, sqlserver);
  expect(result.issues.filter((issue) => issue.severity === 'error')).toEqual(
    [],
  );
  return result.text;
}

const tablesOf = async (schema: string): Promise<string[]> =>
  (
    await rows<{ name: string }>(
      `SELECT name FROM sys.tables WHERE SCHEMA_NAME(schema_id) = N'${schema}'`,
    )
  )
    .map(({ name }) => name)
    .sort(compareCodeUnits);

interface ColumnRow extends CatalogColumn {
  identity: boolean;
}

async function columnsOf(schema: string): Promise<ColumnRow[]> {
  return sortColumns(
    await rows<ColumnRow>(
      `SELECT t.name AS [table], c.name AS [column],
         ROW_NUMBER() OVER (PARTITION BY t.object_id ORDER BY c.column_id) + 0 AS position,
         c.is_nullable AS nullable, c.is_identity AS [identity],
         y.name + CASE
           WHEN y.name IN ('nvarchar', 'varbinary') AND c.max_length = -1 THEN '(max)'
           WHEN y.name = 'nvarchar' THEN CONCAT('(', c.max_length / 2, ')')
           WHEN y.name = 'varbinary' THEN CONCAT('(', c.max_length, ')')
           WHEN y.name = 'decimal' THEN CONCAT('(', c.precision, ',', c.scale, ')')
           WHEN y.name IN ('time', 'datetime2') THEN CONCAT('(', c.scale, ')')
           ELSE '' END AS type
       FROM sys.columns c
       JOIN sys.tables t ON t.object_id = c.object_id
       JOIN sys.types y ON y.user_type_id = c.user_type_id
       WHERE SCHEMA_NAME(t.schema_id) = N'${schema}'`,
    ),
  ).map((row) => ({ ...row, position: Number(row.position) }));
}

const plain = (columns: ColumnRow[]): CatalogColumn[] =>
  columns.map(({ table, column, position, nullable, type }) => ({
    table,
    column,
    position,
    nullable,
    type,
  }));

/** Every comment of `dbo`, keyed as `modelComments` keys them; `null` without one. */
async function commentsOf(): Promise<Record<string, string | null>> {
  const found = await rows<{ key: string; comment: string | null }>(
    `SELECT o.[key], CAST(p.value AS nvarchar(3750)) AS comment FROM (
       SELECT name AS [key], object_id AS id, 0 AS minor FROM sys.tables
         WHERE SCHEMA_NAME(schema_id) = N'dbo'
       UNION ALL
       SELECT t.name + N'.' + c.name, t.object_id, c.column_id FROM sys.columns c
         JOIN sys.tables t ON t.object_id = c.object_id
         WHERE SCHEMA_NAME(t.schema_id) = N'dbo'
     ) o LEFT JOIN sys.extended_properties p
       ON p.class = 1 AND p.major_id = o.id AND p.minor_id = o.minor
      AND p.name = N'MS_Description'`,
  );
  return Object.fromEntries(found.map(({ key, comment }) => [key, comment]));
}

/** One row a column, in key order, gathered under the table and name. */
function gathered(
  found: { table: string; name: string; column: string }[],
): CatalogKey[] {
  const out = new Map<string, CatalogKey>();
  for (const { table, name, column } of found) {
    const id = JSON.stringify([table, name]);
    const key = out.get(id) ?? { table, name, columns: [] };
    key.columns.push(column);
    out.set(id, key);
  }
  return sortKeys([...out.values()]);
}

const keysOf = async (which: string): Promise<CatalogKey[]> =>
  gathered(
    await rows(
      `SELECT t.name AS [table], i.name, c.name AS [column]
       FROM sys.indexes i
       JOIN sys.tables t ON t.object_id = i.object_id
       JOIN sys.index_columns k ON k.object_id = i.object_id AND k.index_id = i.index_id
       JOIN sys.columns c ON c.object_id = k.object_id AND c.column_id = k.column_id
       WHERE ${which} ORDER BY t.name, i.name, k.key_ordinal`,
    ),
  );
const PRIMARY = 'i.is_primary_key = 1';
const UNIQUE = 'i.is_unique_constraint = 1';
const INDEX =
  'i.is_primary_key = 0 AND i.is_unique_constraint = 0 AND i.type > 0';

async function foreignKeysOf(): Promise<CatalogForeignKey[]> {
  const found = await rows<
    Omit<CatalogForeignKey, 'columns' | 'referencedColumns'> & {
      column: string;
      referenced: string;
    }
  >(
    `SELECT OBJECT_NAME(f.parent_object_id) AS [table], f.name,
       CASE WHEN r.schema_id = SCHEMA_ID(N'dbo') THEN r.name
         ELSE SCHEMA_NAME(r.schema_id) + N'.' + r.name END AS [references],
       REPLACE(f.delete_referential_action_desc, '_', ' ') AS deleteRule,
       REPLACE(f.update_referential_action_desc, '_', ' ') AS updateRule,
       COL_NAME(k.parent_object_id, k.parent_column_id) AS [column],
       COL_NAME(k.referenced_object_id, k.referenced_column_id) AS referenced
     FROM sys.foreign_keys f
     JOIN sys.tables r ON r.object_id = f.referenced_object_id
     JOIN sys.foreign_key_columns k ON k.constraint_object_id = f.object_id
     ORDER BY f.object_id, k.constraint_column_id`,
  );
  const out = new Map<string, CatalogForeignKey>();
  for (const { column, referenced, ...one } of found) {
    const key = out.get(one.name) ?? {
      ...one,
      columns: [],
      referencedColumns: [],
    };
    key.columns.push(column);
    key.referencedColumns.push(referenced);
    out.set(one.name, key);
  }
  return sortKeys([...out.values()]);
}

/** Every foreign key and table of the database gone, for the next model. */
async function empty(): Promise<void> {
  await rows(
    `DECLARE @sql nvarchar(max) = N'';
     SELECT @sql += N'ALTER TABLE ' + QUOTENAME(OBJECT_SCHEMA_NAME(parent_object_id)) + N'.'
       + QUOTENAME(OBJECT_NAME(parent_object_id)) + N' DROP CONSTRAINT ' + QUOTENAME(name) + N';'
       FROM sys.foreign_keys;
     SELECT @sql += N'DROP TABLE ' + QUOTENAME(SCHEMA_NAME(schema_id)) + N'.' + QUOTENAME(name) + N';'
       FROM sys.tables;
     EXEC sys.sp_executesql @sql`,
  );
}

const refusal = (text: string) =>
  rows(text).then(
    () => undefined,
    (error: { number?: number; message: string }) => error,
  );

describe('실제 DB: SQL Server 예제', () => {
  let model: Model;

  beforeAll(async () => {
    model = await exampleModel();
    await rows(ddlOf(model));
  });
  afterAll(() => empty());

  test('creates the tables, columns, keys and foreign keys of the example', async () => {
    expect(await tablesOf('dbo')).toEqual(modelTables(model));
    const columns = plain(await columnsOf('dbo'));
    expect(columns).toEqual(exampleColumns('sqlserver'));
    expect(columns).toHaveLength(35);
    expect(await keysOf(PRIMARY)).toEqual(examplePrimaryKeys('sqlserver'));
    expect(await keysOf(UNIQUE)).toEqual(EXAMPLE_UNIQUE_KEYS);
    expect(await keysOf(INDEX)).toEqual(EXAMPLE_INDEXES);
    expect(await foreignKeysOf()).toEqual(
      EXAMPLE_FOREIGN_KEYS.map((key) => ({
        ...key,
        // SQL Server has no RESTRICT.
        deleteRule: key.deleteRule.replace('RESTRICT', 'NO ACTION'),
        updateRule: key.updateRule.replace('RESTRICT', 'NO ACTION'),
      })),
    );
  });

  test('comments every table and column with its logical name', async () => {
    const comments = await commentsOf();
    expect(comments).toEqual(modelComments(model, null));
    expect(Object.keys(comments)).toHaveLength(45);
  });

  test('keeps the referential actions on rows, and the one NULL the export warns of', async () => {
    await rows(
      `INSERT INTO CUSTOMER (CUST_NO, CUST_NM, CUST_TYPE_CD, EMAIL) VALUES (1, N'가', N'P', NULL), (2, N'나', N'P', N'b');
       INSERT INTO ADDRESS (ADDR_NO, CUST_NO, ADDR) VALUES (10, 2, N's'), (11, 2, N'b');
       INSERT INTO ORDERS (ORD_NO, CUST_NO, SHIP_ADDR_NO, BILL_ADDR_NO, ORD_DTM)
         VALUES (100, 1, 10, 11, '2026-12-27T12:00:00');
       DELETE FROM ADDRESS WHERE ADDR_NO = 11`,
    );
    expect(
      await rows(
        'SELECT BILL_ADDR_NO AS bill, IIF(CREATED_AT IS NULL, 0, 1) AS made FROM ORDERS',
      ),
    ).toEqual([{ bill: null, made: 1 }]);
    const held = await refusal('DELETE FROM CUSTOMER WHERE CUST_NO = 1');
    expect(held?.number).toBe(547);
    const second = await refusal(
      "INSERT INTO CUSTOMER (CUST_NO, CUST_NM, CUST_TYPE_CD) VALUES (3, N'다', N'P')",
    );
    expect(second?.number).toBe(2627);
    expect(
      exportDdl(model, sqlserver).issues.map(({ code, path }) => [code, path]),
    ).toEqual([['nullable-unique-key', '/keys/1']]);
  });
});

describe('실제 DB: SQL Server 표 모델', () => {
  let model: Model;
  let linked: string;

  beforeAll(async () => {
    model = tableModel('sqlserver', session!.hex);
    linked = linkedSchemaName(session!.hex);
    const { schemas, sql } = ddlPrerequisites(model, sqlserver);
    expect(schemas).toEqual([linked]);
    // Twice: the statement makes the schema only when it is not there.
    await rows(sql);
    await rows(sql);
    await rows(
      `CREATE TABLE [${linked}].[EXT] ([ext_id] int NOT NULL PRIMARY KEY)`,
    );
    await rows(ddlOf(model));
  });
  afterAll(() => empty());

  test('creates every table and column with its type', async () => {
    expect(await tablesOf('dbo')).toEqual(modelTables(model));
    const columns = await columnsOf('dbo');
    const names: Record<string, string[]> = {};
    for (const { table, column } of columns) (names[table] ??= []).push(column);
    expect(names).toEqual(modelColumns(model));
    expect(
      Object.fromEntries(
        columns
          .filter(({ table }) => table === 'types')
          .map(({ column, type }) => [column, type]),
      ),
    ).toEqual(TABLE_MODEL_TYPES.sqlserver);
    const keys = Object.entries(modelPrimaryKeys(model)).flatMap(([t, all]) =>
      all.map((one) => `${t}.${one}`),
    );
    expect(keys.length).toBeGreaterThan(20);
    expect(
      columns
        .filter((one) => keys.includes(`${one.table}.${one.column}`))
        .filter(({ nullable }) => nullable),
    ).toEqual([]);
    expect(
      columns.find(({ table, column }) => table === 'types' && column === 's10')
        ?.nullable,
    ).toBe(true);
  });

  test('keeps every comment and default to the character', async () => {
    expect(await commentsOf()).toEqual(modelComments(model, null));
    await rows('INSERT INTO [texts] ([id]) VALUES (1)');
    const [row] = await rows<Record<string, unknown>>('SELECT * FROM [texts]');
    let checked = 0;
    for (const { default: given, physical } of entityOf(model, 'texts')
      .attributes) {
      if (given === undefined) continue;
      checked += 1;
      const value = row![physical!.name!];
      if (typeof given === 'object') expect(value).not.toBeNull();
      else expect(value).toBe(given);
    }
    expect(checked).toBe(6);
  });

  test('creates the foreign keys, with every action', async () => {
    expect(await foreignKeysOf()).toEqual(
      tableModelForeignKeys('sqlserver', linked),
    );
  });

  test('gives the generated key to the child as a plain bigint', async () => {
    const auto = (await columnsOf('dbo')).filter(({ table }) =>
      table.startsWith('auto_'),
    );
    expect(auto.map((one) => [one.column, one.type, one.identity])).toEqual([
      ['seq', 'int', false],
      ['parent_id', 'bigint', false],
      ['id', 'bigint', true],
    ]);
  });
});

describe('실제 DB: SQL Server의 까다로운 것', () => {
  afterAll(() => empty());

  test('names it takes for the same are the same for the server', async () => {
    const pairs = [
      ['Order', 'ORDER'],
      ['Ａ', 'a'],
      ['あ', 'ア'],
      ['ｱ', 'ア'],
      ['é', 'é'.normalize('NFD')],
      ['a', 'a '],
      ['ß', 'ss'],
      ['Æ', 'ae'],
      ['ﬁ', 'fi'],
      ['ς', 'σ'],
      ['²', '2'],
      ['a　b', 'a b'],
      ['😀', '😁'],
      ['é', 'e'],
      ['a', 'b'],
    ] as const;
    for (const [a, b] of pairs) {
      const [row] = await rows<{ same: number }>(
        `SELECT CASE WHEN N'${a}' = N'${b}' THEN 1 ELSE 0 END AS same`,
      );
      expect([a, b, row!.same === 1]).toEqual([
        a,
        b,
        sqlserver.nameKey(a) === sqlserver.nameKey(b),
      ]);
    }
  });

  test('keeps a backslash before every kind of line break, and bytes of a text default', async () => {
    const texts = [
      'a\\\nb',
      'a\\\r\nb',
      'a\\\rb',
      'a\\\\\n\\\n',
      "\\'\n]",
      '😀',
      // Over the 4,000 characters of a joined text.
      `${'x'.repeat(3000)}\\\n${'y'.repeat(3000)}`,
    ];
    const noted = (text: string) => text.slice(0, 3003);
    const model = ddlModel({
      entities: [
        table(
          'hard',
          [
            typed('id', { base: 'integer' }, { nullable: false }),
            ...texts.map((text, i) =>
              typed(
                `t${i}`,
                { base: 'string' },
                { name: noted(text), default: text },
              ),
            ),
            ...texts.map((text, i) =>
              typed(`b${i}`, { base: 'binary' }, { default: text }),
            ),
            typed(
              'raw',
              { base: 'binary' },
              {
                default: 'é',
                physical: {
                  name: 'raw',
                  types: { sqlserver: 'varbinary(8)' },
                },
              },
            ),
          ],
          { keys: primaryKey('id'), physical: { name: "h]a'rd" } },
        ),
      ],
    });
    await rows(ddlOf(model));
    await rows("INSERT INTO [h]]a'rd] ([id]) VALUES (1)");
    const [row] = await rows<Record<string, unknown>>(
      "SELECT * FROM [h]]a'rd]",
    );
    const comments = await commentsOf();
    texts.forEach((text, i) => {
      expect(row![`t${i}`]).toBe(text);
      expect((row![`b${i}`] as Buffer).toString('utf8')).toBe(text);
      expect(comments[`h]a'rd.t${i}`]).toBe(noted(text));
    });
    expect((row!.raw as Buffer).toString('utf8')).toBe('é');
    await empty();
  });

  test('keeps the comments written for a table, a column and every kind of key', async () => {
    await rows(ddlOf(commentedModel()));
    expect(
      await rows(
        `SELECT p.class_desc AS class, COALESCE(i.name, c.name, N'') AS name, CAST(p.value AS nvarchar(3750)) AS comment
           FROM sys.extended_properties p
           LEFT JOIN sys.indexes i ON p.class = 7 AND i.object_id = p.major_id AND i.index_id = p.minor_id
           LEFT JOIN sys.columns c ON p.class = 1 AND c.object_id = p.major_id AND c.column_id = p.minor_id
          WHERE p.major_id = OBJECT_ID(N'dbo.commented') ORDER BY 1 DESC, 2`,
      ),
    ).toEqual([
      { class: 'OBJECT_OR_COLUMN', name: '', comment: "table's\ncomment" },
      { class: 'OBJECT_OR_COLUMN', name: 'a', comment: 'column comment' },
      { class: 'OBJECT_OR_COLUMN', name: 'b', comment: 'B 열' },
      { class: 'INDEX', name: 'c_ix', comment: "it's an index" },
      { class: 'INDEX', name: 'c_pk', comment: '기본 키' },
      { class: 'INDEX', name: 'c_uq', comment: 'unique' },
    ]);
    await empty();
  });

  test('one cascade path: every made-up schema runs, and what was left out is refused', async () => {
    const ACTIONS: ReferentialAction[] = [
      'none',
      'cascade',
      'cascade',
      'set-null',
      'set-default',
    ];
    let seed = 20261227;
    const pick = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return (seed >> 8) % n;
    };
    let limited = 0;
    for (let round = 0; round < 40; round += 1) {
      const tables = 2 + pick(3);
      const links: RelationshipData[] = [];
      const columns: Parameters<typeof table>[1][] = Array.from(
        { length: tables },
        () => [typed('id', { base: 'integer' }, { nullable: false })],
      );
      for (let i = 0; i < 6; i += 1) {
        const child = pick(tables);
        links.push(
          relationship(`r${i}`, `t${pick(tables)}`, `t${child}`, {
            referentialIntegrity: {
              parentDelete: ACTIONS[pick(5)]!,
              parentUpdate: ACTIONS[pick(5)]!,
            },
          }),
        );
        columns[child]!.push(
          typed(
            `f${i}`,
            { base: 'integer' },
            {
              rolenamed: true,
              default: 1,
              migratedFrom: migratedFrom(`r${i}`, 'id'),
            },
          ),
        );
      }
      const model = ddlModel({
        entities: columns.map((all, i) =>
          table(`t${i}`, all, { keys: primaryKey('id') }),
        ),
        relationships: links,
      });
      const { issues, text } = exportDdl(model, sqlserver);
      await rows(text);
      // The last foreign key that lost an action: with it, the server refuses.
      for (const issue of issues) {
        if (issue.code !== 'referential-action-limited') continue;
        limited += 1;
        const [, link, on, action] =
          /"(r\d)".*ON (DELETE|UPDATE) ([A-Z ]+) is/.exec(issue.message)!;
        const child = links.find(({ id }) => id === link)!.child;
        const [found] = await rows<{ sql: string }>(
          `SELECT CONCAT('ON DELETE ', REPLACE(delete_referential_action_desc, '_', ' '),
             ' ON UPDATE ', REPLACE(update_referential_action_desc, '_', ' ')) AS sql
           FROM sys.foreign_keys WHERE name = N'${child}_${link}'`,
        );
        const parent = links.find(({ id }) => id === link)!.parent;
        const column = link!.replace('r', 'f');
        const rule = found!.sql.replace(
          `ON ${on} NO ACTION`,
          `ON ${on} ${action}`,
        );
        const again = await refusal(
          `BEGIN TRAN; ALTER TABLE ${child} DROP CONSTRAINT ${child}_${link};
           ALTER TABLE ${child} ADD CONSTRAINT ${child}_${link} FOREIGN KEY (${column}) REFERENCES ${parent} (id) ${rule}; COMMIT`,
        );
        await rows('IF @@TRANCOUNT > 0 ROLLBACK');
        expect(again, `${round} ${issue.message}`).toBeDefined();
      }
      await empty();
    }
    expect(limited).toBeGreaterThan(20);
  });
});
