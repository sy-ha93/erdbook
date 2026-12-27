import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { compareCodeUnits } from '../../compare.js';
import { ddlDialects } from '../../ddl/dialects/index.js';
import { exportDdl } from '../../ddl/export.js';
import { ddlPrerequisites } from '../../ddl/prerequisites.js';
import type { DataType, Model } from '../../model/types.js';
import { exampleModel } from '../editing.js';
import { Ledger, openOracle, type OracleSession } from './connect.js';
import {
  type CatalogColumn,
  type CatalogForeignKey,
  type CatalogKey,
  EXAMPLE_FOREIGN_KEYS,
  EXAMPLE_INDEXES,
  EXAMPLE_UNIQUE_KEYS,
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
} from './models.js';
import { linkedSchemaName, tableModel } from './table-model.js';

/** `docs/specs/ddl-oracle.md`: the exported DDL on a real Oracle. */

const ledger = new Ledger();
let session: OracleSession;
beforeAll(async () => {
  session = await openOracle(ledger);
});
afterAll(() => ledger.clean());

const { oracle } = ddlDialects;
const rows = <T>(text: string) => session.query<T>(text);

function ddlOf(model: Model): string {
  const { text, issues } = exportDdl(model, oracle);
  expect(issues.filter(({ severity }) => severity === 'error')).toEqual([]);
  return text;
}

const tables = async () =>
  (await rows<{ n: string }>('SELECT table_name AS "n" FROM user_tables'))
    .map(({ n }) => n)
    .sort(compareCodeUnits);

async function columns(): Promise<(CatalogColumn & { identity: boolean })[]> {
  const found = await rows<{
    table: string;
    column: string;
    position: number;
    nullable: string;
    identity: string;
    type: string;
  }>(
    `SELECT c.table_name AS "table", c.column_name AS "column", c.column_id AS "position",
       c.nullable AS "nullable", c.identity_column AS "identity",
       c.data_type || CASE
         WHEN c.data_type = 'VARCHAR2' THEN '(' || c.char_length || DECODE(c.char_used, 'C', ' CHAR', ' BYTE') || ')'
         WHEN c.data_type = 'NUMBER' AND c.data_precision IS NOT NULL THEN '(' || c.data_precision || ',' || c.data_scale || ')'
         WHEN c.data_type = 'FLOAT' THEN '(' || c.data_precision || ')'
         WHEN c.data_type = 'RAW' THEN '(' || c.data_length || ')' END AS "type"
     FROM user_tab_columns c JOIN user_tables t ON t.table_name = c.table_name`,
  );
  return sortColumns(
    found.map((one) => ({
      ...one,
      nullable: one.nullable === 'Y',
      identity: one.identity === 'YES',
    })),
  );
}
const plain = (all: Awaited<ReturnType<typeof columns>>): CatalogColumn[] =>
  all.map(({ table, column, position, nullable, type }) => ({
    table,
    column,
    position,
    nullable,
    type,
  }));

const comments = async (): Promise<Record<string, string | null>> =>
  Object.fromEntries(
    (
      await rows<{ key: string; comment: string | null }>(
        `SELECT c.table_name AS "key", c.comments AS "comment" FROM user_tab_comments c
           JOIN user_tables t ON t.table_name = c.table_name
         UNION ALL
         SELECT c.table_name || '.' || c.column_name, c.comments FROM user_col_comments c
           JOIN user_tables t ON t.table_name = c.table_name`,
      )
    ).map(({ key, comment }) => [key, comment]),
  );

function gathered(
  found: { table: string; name: string; column: string }[],
): CatalogKey[] {
  const out = new Map<string, CatalogKey>();
  for (const { table, name, column } of found) {
    const key = out.get(name) ?? { table, name, columns: [] };
    key.columns.push(column);
    out.set(name, key);
  }
  return sortKeys([...out.values()]);
}
const constraints = async (type: 'P' | 'U') =>
  gathered(
    await rows(
      `SELECT c.table_name AS "table", c.constraint_name AS "name", k.column_name AS "column"
       FROM user_constraints c JOIN user_cons_columns k ON k.constraint_name = c.constraint_name
       WHERE c.constraint_type = '${type}' AND c.generated = 'USER NAME'
       ORDER BY c.constraint_name, k.position`,
    ),
  );
const indexes = async () =>
  gathered(
    await rows(
      `SELECT i.table_name AS "table", i.index_name AS "name", k.column_name AS "column"
       FROM user_indexes i JOIN user_ind_columns k ON k.index_name = i.index_name
       WHERE i.uniqueness = 'NONUNIQUE' AND i.index_type = 'NORMAL'
       ORDER BY i.index_name, k.column_position`,
    ),
  );

async function foreignKeys(): Promise<CatalogForeignKey[]> {
  const found = await rows<{
    table: string;
    name: string;
    references: string;
    rule: string;
    column: string;
    referenced: string;
  }>(
    `SELECT c.table_name AS "table", c.constraint_name AS "name", c.delete_rule AS "rule",
       CASE WHEN c.r_owner = USER THEN '' ELSE c.r_owner || '.' END || r.table_name AS "references",
       k.column_name AS "column", r.column_name AS "referenced"
     FROM user_constraints c
     JOIN user_cons_columns k ON k.constraint_name = c.constraint_name
     JOIN all_cons_columns r ON r.owner = c.r_owner AND r.constraint_name = c.r_constraint_name
       AND r.position = k.position
     WHERE c.constraint_type = 'R' ORDER BY c.constraint_name, k.position`,
  );
  const out = new Map<string, CatalogForeignKey>();
  for (const one of found) {
    const key = out.get(one.name) ?? {
      table: one.table,
      name: one.name,
      references: one.references,
      deleteRule: one.rule,
      updateRule: 'NO ACTION',
      columns: [],
      referencedColumns: [],
    };
    key.columns.push(one.column);
    key.referencedColumns.push(one.referenced);
    out.set(one.name, key);
  }
  return sortKeys([...out.values()]);
}

/** Every table of the user gone, for the next model. */
async function empty(): Promise<void> {
  for (const name of await tables()) {
    await rows(`DROP TABLE "${name}" CASCADE CONSTRAINTS PURGE`);
  }
}

describe('실제 DB: Oracle 예제', () => {
  let model: Model;
  beforeAll(async () => {
    model = await exampleModel();
    await session.script(ddlOf(model));
  });
  afterAll(empty);

  test('creates the tables, columns, keys, foreign keys and comments of the example', async () => {
    expect(await tables()).toEqual(modelTables(model));
    expect(plain(await columns())).toEqual(exampleColumns('oracle'));
    expect(await constraints('P')).toEqual(examplePrimaryKeys('oracle'));
    expect(await constraints('U')).toEqual(EXAMPLE_UNIQUE_KEYS);
    expect(await indexes()).toEqual(EXAMPLE_INDEXES);
    expect(await foreignKeys()).toEqual(
      EXAMPLE_FOREIGN_KEYS.map((one) => ({
        ...one,
        deleteRule: one.deleteRule.replace('RESTRICT', 'NO ACTION'),
        updateRule: 'NO ACTION',
      })),
    );
    expect(await comments()).toEqual(modelComments(model, null));
  });

  test('refuses to delete a parent in use, and sets NULL', async () => {
    await session.script(
      `INSERT INTO CUSTOMER (CUST_NO, CUST_NM, CUST_TYPE_CD) VALUES (1, '가', 'P');
INSERT INTO ADDRESS (ADDR_NO, CUST_NO, ADDR) VALUES (10, 1, 's');
INSERT INTO ADDRESS (ADDR_NO, CUST_NO, ADDR) VALUES (11, 1, 'b');
INSERT INTO ORDERS (ORD_NO, CUST_NO, SHIP_ADDR_NO, BILL_ADDR_NO, ORD_DTM) VALUES (100, 1, 10, 11, SYSTIMESTAMP);
DELETE FROM ADDRESS WHERE ADDR_NO = 11;`,
    );
    expect(
      await rows(
        'SELECT BILL_ADDR_NO AS "bill", NVL2(CREATED_AT, 1, 0) AS "made" FROM ORDERS',
      ),
    ).toEqual([{ bill: null, made: 1 }]);
    await expect(
      rows('DELETE FROM CUSTOMER WHERE CUST_NO = 1'),
    ).rejects.toThrow(/ORA-02292/);
  });
});

describe('실제 DB: Oracle 표 모델', () => {
  let model: Model;
  let linked: string;
  beforeAll(async () => {
    model = tableModel('oracle', session.hex);
    linked = linkedSchemaName(session.hex);
    const { schemas, sql } = ddlPrerequisites(model, oracle);
    expect(schemas).toEqual([linked]);
    await session.script(sql);
    await rows(
      `CREATE TABLE "${linked}"."EXT" ("ext_id" number(10) NOT NULL PRIMARY KEY)`,
    );
    // A role does not let a user refer to another's table, and none grants to itself.
    await session.admin(
      `GRANT REFERENCES ON "${linked}"."EXT" TO "${session.database}"`,
    );
    await session.script(ddlOf(model));
  });
  afterAll(empty);

  test('creates every table and column with its type', async () => {
    expect(await tables()).toEqual(modelTables(model));
    const all = await columns();
    const names: Record<string, string[]> = {};
    for (const { table, column } of all) (names[table] ??= []).push(column);
    expect(names).toEqual(modelColumns(model));
    expect(
      Object.fromEntries(
        all
          .filter(({ table }) => table === 'types')
          .map(({ column, type }) => [column, type]),
      ),
    ).toEqual(TABLE_MODEL_TYPES.oracle);
    const keys = Object.entries(modelPrimaryKeys(model)).flatMap(([t, some]) =>
      some.map((one) => `${t}.${one}`),
    );
    expect(keys.length).toBeGreaterThan(20);
    expect(
      all.filter(
        (one) => one.nullable && keys.includes(`${one.table}.${one.column}`),
      ),
    ).toEqual([]);
  });

  test('keeps every comment and default to the character', async () => {
    expect(await comments()).toEqual(modelComments(model, null));
    await rows('INSERT INTO "texts" ("id") VALUES (1)');
    const [row] = await rows<Record<string, unknown>>('SELECT * FROM "texts"');
    expect(row).toMatchObject({
      note: "it's \\ 한글\r\nline",
      n: 42,
      dec: 1.5,
      flag: 1,
    });
    expect(row!.made).toBeInstanceOf(Date);
    expect(row!.uid).toHaveLength(16);
  });

  test('creates the foreign keys, and gives a generated key to the child as a plain number', async () => {
    expect(await foreignKeys()).toEqual(
      tableModelForeignKeys('oracle', linked),
    );
    expect(
      (await columns())
        .filter(({ table }) => table.startsWith('auto_'))
        .map((one) => [one.column, one.type, one.identity]),
    ).toEqual([
      ['seq', 'NUMBER(10,0)', false],
      ['parent_id', 'NUMBER(19,0)', false],
      ['id', 'NUMBER(19,0)', true],
    ]);
  });
});

describe('실제 DB: Oracle의 까다로운 것', () => {
  afterAll(empty);

  test('a default of each type is the value, whatever the session’s formats', async () => {
    const of = (id: string, type: DataType, value: string) =>
      typed(id, type, { default: value });
    const long = "가'나\n".repeat(1500);
    const model = ddlModel({
      entities: [
        table('d', [
          typed('id', { base: 'integer' }),
          of('day', { base: 'date' }, '2026-01-02'),
          of('at', { base: 'datetime' }, '2026-01-02T03:04:05.25'),
          of('early', { base: 'datetime' }, '2026-01-02'),
          of('clock', { base: 'time', precision: 9 }, '9:08:01.123456789'),
          of('zoned', { base: 'datetime' }, '2026-01-02T03:04:05Z'),
          typed(
            'raw_not_null',
            { base: 'integer' },
            {
              default: 5,
              physical: {
                name: 'raw_not_null',
                types: { oracle: 'number(10) NOT NULL' },
              },
            },
          ),
          of('raw', { base: 'binary', length: 9 }, '가a'),
          of('lob', { base: 'binary' }, '가a'),
          of('u', { base: 'uuid' }, '00112233-4455-6677-8899-aabbccddeeff'),
          of('long', { base: 'string' }, long),
          typed(
            'raw_day',
            { base: 'date' },
            {
              default: '2026-01-02 03:04',
              physical: { name: 'raw_day', types: { oracle: 'date' } },
            },
          ),
        ]),
      ],
    });
    await session.script(ddlOf(model));
    await rows(`ALTER SESSION SET NLS_DATE_FORMAT = 'DD/MM/RR'`);
    await rows('INSERT INTO "d" ("id") VALUES (1)');
    const [row] = await rows<Record<string, unknown>>(
      `SELECT TO_CHAR("day", 'YYYY-MM-DD HH24:MI') AS "day", TO_CHAR("at", 'YYYY-MM-DD HH24:MI:SS.FF2') AS "at",
         TO_CHAR("early", 'YYYY-MM-DD HH24:MI:SS') AS "early", TO_CHAR("clock") AS "clock",
         TO_CHAR("zoned", 'YYYY-MM-DD HH24:MI:SS') AS "zoned", "raw_not_null",
         RAWTOHEX("raw") AS "raw", RAWTOHEX(DBMS_LOB.SUBSTR("lob", 9)) AS "lob", RAWTOHEX("u") AS "u",
         "long", TO_CHAR("raw_day", 'YYYY-MM-DD HH24:MI') AS "raw_day" FROM "d"`,
    );
    expect(row).toEqual({
      day: '2026-01-02 00:00',
      at: '2026-01-02 03:04:05.25',
      early: '2026-01-02 00:00:00',
      clock: '+0 09:08:01.123456789',
      zoned: '2026-01-02 03:04:05',
      raw_not_null: 5,
      raw: 'EAB08061',
      lob: 'EAB08061',
      u: '00112233445566778899AABBCCDDEEFF',
      long,
      raw_day: '2026-01-02 03:04',
    });
  });

  test('a second index over the same columns is left out: the server refuses it', async () => {
    const model = ddlModel({
      entities: [
        table(
          'k',
          [typed('a', { base: 'integer' }), typed('b', { base: 'integer' })],
          {
            keys: [
              ...primaryKey('a')!,
              { id: 'u', kind: 'alternate', attributes: ['a'] },
              { id: 'i', kind: 'inversion', attributes: ['a'] },
              { id: 'j', kind: 'inversion', attributes: ['a', 'b'] },
              { id: 'l', kind: 'inversion', attributes: ['b', 'a'] },
              { id: 'm', kind: 'inversion', attributes: ['a', 'b'] },
            ],
          },
        ),
      ],
    });
    await session.script(ddlOf(model));
    expect((await indexes()).map(({ name }) => name)).toEqual(['k_j', 'k_l']);
    await expect(rows('CREATE INDEX "x" ON "k" ("a")')).rejects.toThrow(
      /ORA-01408/,
    );
    await expect(
      rows('ALTER TABLE "k" ADD CONSTRAINT "x" UNIQUE ("a")'),
    ).rejects.toThrow(/ORA-02261/);
  });

  test('a second foreign key over the same columns is left out: the server refuses it', async () => {
    const id = (name: string) =>
      typed(name, { base: 'integer' }, { nullable: false });
    const model = ddlModel({
      entities: [
        table('fp', [id('a'), id('b')], {
          keys: [
            ...primaryKey('a', 'b')!,
            { id: 'u', kind: 'alternate', attributes: ['b', 'a'] },
          ],
        }),
        table(
          'fc',
          ['a', 'b'].map((name) =>
            typed(
              name,
              { base: 'integer' },
              {
                migratedFrom: ['r1', 'r2'].map((relationship) => ({
                  relationship,
                  attribute: name,
                })),
              },
            ),
          ),
        ),
      ],
      relationships: [
        relationship('r1', 'fp', 'fc'),
        relationship('r2', 'fp', 'fc', { parentKey: 'u' }),
      ],
    });
    await session.script(ddlOf(model));
    expect((await foreignKeys()).map(({ name }) => name)).toEqual(['fc_r1']);
    await expect(
      rows(
        'ALTER TABLE "fc" ADD FOREIGN KEY ("b", "a") REFERENCES "fp" ("b", "a")',
      ),
    ).rejects.toThrow(/ORA-02275/);
  });

  test('tables of several schemas, with foreign keys between them', async () => {
    const place = (id: string, schema: string) => ({
      keys: [
        ...primaryKey('id')!,
        { id: 'ix', kind: 'inversion' as const, attributes: ['id', 'v'] },
      ],
      physical: { name: id, schema: `erdbook_${session.hex}_${schema}` },
    });
    const id = () => typed('id', { base: 'integer' }, { nullable: false });
    const v = () => typed('v', { base: 'integer' });
    const model = ddlModel({
      entities: [
        table('p', [id(), v()], place('p', 'x')),
        table(
          'c',
          [
            id(),
            v(),
            typed(
              'p_id',
              { base: 'integer' },
              {
                rolenamed: true,
                migratedFrom: migratedFrom('p_c', 'id'),
              },
            ),
          ],
          place('c', 'y'),
        ),
      ],
      relationships: [relationship('p_c', 'p', 'c')],
    });
    await session.script(ddlPrerequisites(model, oracle).sql);
    await session.script(ddlOf(model));
    expect(
      await rows(
        `SELECT owner AS "owner", index_name AS "name" FROM all_indexes
         WHERE owner LIKE 'erdbook_${session.hex}_%' AND index_name LIKE '%_ix' ORDER BY owner`,
      ),
    ).toEqual([
      { owner: `erdbook_${session.hex}_x`, name: 'p_ix' },
      { owner: `erdbook_${session.hex}_y`, name: 'c_ix' },
    ]);
  });
});
