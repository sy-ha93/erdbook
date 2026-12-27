import { DatabaseSync } from 'node:sqlite';
import { describe, expect, test } from 'vitest';
import type { DataType, KeyData, ReadonlyModel } from '../model/types.js';
import {
  ddlModel,
  migratedFrom,
  primaryKey,
  relationship,
  table,
  typed,
} from '../testing/ddl/models.js';
import { exampleModel } from '../testing/editing.js';
import { ddlDialects } from './dialects/index.js';
import { exportDdl } from './export.js';
import { ddlPrerequisites } from './prerequisites.js';

/** `docs/specs/ddl-sqlite.md`. SQLite comes with Node, so the DDL runs here. */

const { sqlite } = ddlDialects;
const int = { base: 'integer' } as const;
const text = { base: 'string', length: 20 } as const;
const raw = (name: string, type: string) => ({
  physical: { name, types: { sqlite: type } },
});

const run = (model: ReadonlyModel) => {
  const result = exportDdl(model, sqlite);
  return {
    ...result,
    codes: result.issues.map(({ code, severity }) => [code, severity]),
  };
};
/** An empty database with the model's tables. */
const made = (model: ReadonlyModel) => {
  const { text, issues } = exportDdl(model, sqlite);
  expect(issues.filter(({ severity }) => severity === 'error')).toEqual([]);
  const db = new DatabaseSync(':memory:');
  db.exec(ddlPrerequisites(model, sqlite).sql);
  db.exec(text);
  const all = (sql: string) =>
    db
      .prepare(sql)
      .all()
      .map((row) => ({ ...row }));
  return { db, all, text };
};
const one = (type: DataType, extra: object = {}) =>
  ddlModel({ entities: [table('t', [typed('a', type, extra)])] });

describe('SQLite 내보내기', () => {
  test('the example is the golden file, and the database has all of it', async () => {
    const model = await exampleModel();
    const result = run(model);
    await expect(result.text).toMatchFileSnapshot('golden/shop.sqlite.sql');
    expect(result.codes).toEqual([]);
    const { all } = made(model);
    const { counts } = result;
    const tables = all(
      `SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name`,
    ).map(({ name }) => String(name));
    expect(tables).toHaveLength(counts.tables);
    const sum = (pragma: string, where = '1') =>
      tables.reduce(
        (n, name) =>
          n +
          Number(
            all(
              `SELECT count(*) AS n FROM ${pragma}('${name}') WHERE ${where}`,
            )[0]!.n,
          ),
        0,
      );
    expect({
      columns: sum('pragma_table_info'),
      foreignKeys: sum('pragma_foreign_key_list', 'seq = 0'),
      indexes: sum('pragma_index_list', `origin = 'c'`),
      uniqueKeys: sum('pragma_index_list', `origin = 'u'`),
    }).toEqual({
      columns: counts.columns,
      foreignKeys: counts.foreignKeys,
      indexes: counts.indexes,
      uniqueKeys: counts.uniqueKeys,
    });
  });

  test.each<[DataType, string, string?]>([
    [text, 'varchar(20)'],
    [{ base: 'string' }, 'text'],
    [int, 'integer'],
    [{ base: 'decimal' }, 'decimal'],
    [{ base: 'decimal', precision: 15, scale: 2 }, 'decimal(15,2)'],
    [{ base: 'decimal', precision: 16 }, 'decimal(16)', 'type-approximated'],
    [{ base: 'decimal', scale: 2 }, '', 'unsupported-type'],
    [{ base: 'float', precision: 9 }, 'real'],
    [{ base: 'boolean' }, 'boolean'],
    [{ base: 'date' }, 'date'],
    [{ base: 'time' }, 'time'],
    [{ base: 'datetime', precision: 3 }, 'datetime(3)'],
    [{ base: 'binary', length: 9 }, 'blob'],
    [{ base: 'json' }, 'text'],
    [{ base: 'uuid' }, 'char(36)'],
  ])('%j is %s', (type, written, code) => {
    const result = run(one(type));
    expect(result.codes.map(([name]) => name)).toEqual(code ? [code] : []);
    if (written === '') expect(result.text).toBe('');
    else {
      expect(result.text).toContain(`  "a" ${written}\n`);
      made(one(type));
    }
  });

  test('comments stay in the text the database keeps, more lines and the last one too', () => {
    const { all } = made(
      ddlModel({
        entities: [
          table(
            't',
            [
              typed('a', int, { name: '하나; 둘' }),
              typed('b', int, {
                physical: { name: 'b', comment: "it's\r\n\n-- two" },
              }),
            ],
            {
              name: '표',
              physical: { name: 'ta"ble' },
              keys: [
                {
                  id: 'i',
                  kind: 'inversion',
                  attributes: ['a', 'b'],
                  physical: { comment: 'of the index' },
                },
              ] as KeyData[],
            },
          ),
        ],
      }),
    );
    const [first, second] = all('SELECT sql FROM sqlite_schema').map((row) =>
      String(row.sql),
    );
    expect(first).toBe(`CREATE TABLE "ta""ble" ( -- 표
  "a" integer, -- 하나; 둘
  "b" integer -- it's
  --
  -- -- two
)`);
    expect(second).toContain('( -- of the index\n  "a", "b"\n)');
  });

  test('AUTOINCREMENT is written in the key, and a foreign key does not take it', () => {
    const model = ddlModel({
      entities: [
        table(
          'p',
          [
            typed('id', int, {
              nullable: false,
              ...raw('id', 'INTEGER PRIMARY KEY AUTOINCREMENT'),
            }),
            typed('v', int),
          ],
          { keys: primaryKey('id') },
        ),
        table('c', [
          typed('p_id', int, {
            rolenamed: true,
            ...raw('p_id', 'integer autoincrement'),
            migratedFrom: migratedFrom('r', 'id'),
          }),
        ]),
      ],
      relationships: [relationship('r', 'p', 'c')],
    });
    const { db, all, text: ddl } = made(model);
    expect(ddl).toContain('PRIMARY KEY ("id" AUTOINCREMENT)');
    expect(ddl.match(/autoincrement/gi)).toHaveLength(1);
    db.exec(
      'INSERT INTO p (v) VALUES (1), (2); DELETE FROM p WHERE v = 2; INSERT INTO p (v) VALUES (3)',
    );
    expect(all('SELECT id FROM p')).toEqual([{ id: 1 }, { id: 3 }]);
  });

  test.each([
    ['another type', 'bigint autoincrement', ['a']],
    ['a key of two', 'integer autoincrement', ['a', 'b']],
    ['no key', 'integer autoincrement', []],
  ])('AUTOINCREMENT with %s is an error', (_, type, key) => {
    expect(
      run(
        ddlModel({
          entities: [
            table(
              't',
              [
                typed('a', int, { nullable: false, ...raw('a', type) }),
                typed('b', int, { nullable: false }),
              ],
              key.length > 0 ? { keys: primaryKey(...key) } : {},
            ),
          ],
        }),
      ).codes,
    ).toEqual([['unsupported-type', 'error']]);
  });

  test('foreign keys work in a circle and in every way', () => {
    const { db, all } = made(
      ddlModel({
        entities: [
          table(
            'a',
            [
              typed('id', int, { nullable: false }),
              typed('b_id', int, {
                rolenamed: true,
                migratedFrom: migratedFrom('ba', 'id'),
              }),
            ],
            { keys: primaryKey('id') },
          ),
          table(
            'b',
            [
              typed('id', int, { nullable: false }),
              typed('a_id', int, {
                rolenamed: true,
                default: 1,
                migratedFrom: migratedFrom('ab', 'id'),
              }),
            ],
            { keys: primaryKey('id') },
          ),
        ],
        relationships: [
          relationship('ab', 'a', 'b', {
            referentialIntegrity: { parentDelete: 'set-default' },
          }),
          relationship('ba', 'b', 'a', {
            referentialIntegrity: {
              parentDelete: 'set-null',
              parentUpdate: 'cascade',
            },
          }),
        ],
      }),
    );
    db.exec(
      'INSERT INTO a VALUES (1, NULL), (2, NULL); INSERT INTO b VALUES (7, 2); UPDATE a SET b_id = 7; UPDATE b SET id = 8; DELETE FROM a WHERE id = 2',
    );
    expect(all('SELECT * FROM a')).toEqual([{ id: 1, b_id: 8 }]);
    expect(all('SELECT * FROM b')).toEqual([{ id: 8, a_id: 1 }]);
    expect(() => db.exec('INSERT INTO b VALUES (9, 99)')).toThrow(
      /FOREIGN KEY/,
    );
  });

  test('defaults are what they say', () => {
    const { db, all } = made(
      ddlModel({
        entities: [
          table('t', [
            typed('k', int),
            typed('s', text, { default: "it's" }),
            typed('b', { base: 'boolean' }, { default: true }),
            typed('x', { base: 'binary' }, { default: '가' }),
            typed('j', { base: 'json' }, { default: '1' }),
            typed('e', text, {
              default: { expression: `lower('NOW()') || upper('x')` },
            }),
          ]),
        ],
      }),
    );
    db.exec('INSERT INTO t (k) VALUES (1)');
    expect(all('SELECT s, b, hex(x) AS x, j, e FROM t')).toEqual([
      { s: "it's", b: 1, x: 'EAB080', j: '1', e: 'now()X' },
    ]);
  });

  test('a function SQLite has not is told', () => {
    const now = (expression: string) =>
      run(one({ base: 'datetime' }, { default: { expression } })).codes;
    expect(now('now()')).toEqual([['default-refused', 'warning']]);
    expect(now('CURRENT_TIMESTAMP')).toEqual([]);
    expect(now(`datetime('now', 'localtime')`)).toEqual([]);
  });

  test('schemas go, once told of, and tables of two may clash', () => {
    const at = (id: string, name: string, schema: string) =>
      table(id, [typed('a', int)], { physical: { name, schema } });
    const two = run(
      ddlModel({
        entities: [at('x', 'X', 's'), at('y', 'Y', 's'), at('z', 'Z', 'main')],
      }),
    );
    expect(two.codes).toEqual([['schema-not-written', 'warning']]);
    expect(two.text).toContain('CREATE TABLE "X"');
    expect(
      run(ddlModel({ entities: [at('x', 'T', 's'), at('y', 't', 'u')] })).codes,
    ).toContainEqual(['duplicate-name', 'error']);
  });

  test('a table cannot be named sqlite_', () => {
    expect(
      run(
        ddlModel({
          entities: [
            table('x', [typed('a', int)], { physical: { name: 'SQLite_x' } }),
          ],
        }),
      ).codes,
    ).toEqual([['identifier-not-allowed', 'error']]);
  });
});
