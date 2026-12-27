import { describe, expect, test } from 'vitest';
import { exampleModel } from '../testing/editing.js';
import {
  ddlModel,
  migratedFrom,
  primaryKey,
  relationship,
  table,
  typed,
} from '../testing/ddl/models.js';
import type { DataType, ReferentialAction } from '../model/types.js';
import { CascadePaths } from './cascades.js';
import { ddlDialects } from './dialects/index.js';
import { exportDdl } from './export.js';
import { ddlPrerequisites } from './prerequisites.js';

const { sqlserver } = ddlDialects;
const codes = (model: Parameters<typeof exportDdl>[0]) =>
  exportDdl(model, sqlserver).issues.map(({ code, severity, path }) => [
    code,
    severity,
    path,
  ]);

describe('SQL Server 내보내기', () => {
  test('the example is the golden file, with one warning', async () => {
    const result = exportDdl(await exampleModel(), sqlserver);
    await expect(result.text).toMatchFileSnapshot('golden/shop.sqlserver.sql');
    expect(result.issues.map(({ code }) => code)).toEqual([
      'nullable-unique-key',
    ]);
    expect(result.counts).toEqual({
      tables: 10,
      columns: 35,
      primaryKeys: 10,
      uniqueKeys: 3,
      indexes: 1,
      foreignKeys: 12,
    });
  });

  test.each<[DataType, string, string?]>([
    [{ base: 'string', length: 4000 }, 'nvarchar(4000)'],
    [{ base: 'string', length: 4001 }, 'nvarchar(max)', 'type-approximated'],
    [{ base: 'string' }, 'nvarchar(max)'],
    [{ base: 'integer' }, 'int'],
    [{ base: 'decimal' }, 'decimal', 'type-approximated'],
    [{ base: 'decimal', precision: 38 }, 'decimal(38)'],
    [{ base: 'decimal', precision: 39 }, '', 'unsupported-type'],
    [{ base: 'decimal', precision: 3, scale: 4 }, '', 'unsupported-type'],
    [{ base: 'float', precision: 53 }, 'float(53)'],
    [{ base: 'float', precision: 54 }, '', 'unsupported-type'],
    [{ base: 'boolean' }, 'bit'],
    [{ base: 'time', precision: 7 }, 'time(7)'],
    [{ base: 'time', precision: 8 }, '', 'unsupported-type'],
    [{ base: 'datetime' }, 'datetime2'],
    [{ base: 'datetime', precision: 8 }, '', 'unsupported-type'],
    [{ base: 'binary', length: 8000 }, 'varbinary(8000)'],
    [{ base: 'binary', length: 8001 }, 'varbinary(max)', 'type-approximated'],
    [{ base: 'json' }, 'nvarchar(max)'],
    [{ base: 'uuid' }, 'uniqueidentifier'],
  ])('%j is %s', (type, text, code) => {
    const { mapType } = sqlserver;
    const mapping = mapType(type);
    expect('text' in mapping ? mapping.text : '').toBe(text);
    expect(
      codes(ddlModel({ entities: [table('t', [typed('c', type)])] })).map(
        ([one]) => one,
      ),
    ).toEqual(code === undefined ? [] : [code]);
  });

  test('a type with no length is in no key', () => {
    const model = ddlModel({
      entities: [
        table('t', [typed('c', { base: 'string' }, { nullable: false })], {
          keys: primaryKey('c'),
        }),
      ],
    });
    expect(codes(model)).toEqual([
      ['key-type', 'error', '/keys/0/attributes/0'],
    ]);
  });

  test.each([
    ['bigint IDENTITY(1,1)', 'bigint'],
    ['int identity', 'int'],
    ['decimal(9,0)IDENTITY (10, -5) NOT FOR REPLICATION', 'decimal(9,0)'],
    ['varchar(20)', 'varchar(20)'],
  ])('a child of %s has %s', (parent, child) => {
    expect(sqlserver.foreignKeyType(parent)).toEqual({ text: child });
  });

  test('a child of a rowversion keeps the type, with a warning', () => {
    for (const text of ['rowversion', ' TIMESTAMP ']) {
      expect(sqlserver.foreignKeyType(text)).toEqual({ text, identity: true });
    }
  });

  test('a table with no schema is in dbo: one there of its name is an error, one elsewhere is nothing', () => {
    const with_ = (schema: string) =>
      codes(
        ddlModel({
          entities: [
            table('a', [typed('c', { base: 'integer' })]),
            table('b', [typed('c', { base: 'integer' })], {
              physical: { name: 'a', schema },
            }),
          ],
        }),
      );
    expect(with_('DBO')).toEqual([['duplicate-name', 'error', '']]);
    expect(with_('sales')).toEqual([]);
    expect(with_('sys')).toEqual([
      ['identifier-not-allowed', 'error', '/physical/schema'],
    ]);
  });

  test('a unique key over a column of the primary key allows no NULL', () => {
    const model = ddlModel({
      entities: [
        table(
          't',
          [
            typed('c', { base: 'integer' }, { nullable: false }),
            typed('d', { base: 'integer' }),
          ],
          {
            keys: [
              { id: 'ak', kind: 'alternate', attributes: ['c', 'd'] },
              ...primaryKey('c', 'd')!,
            ],
          },
        ),
      ],
    });
    expect(codes(model).map(([code]) => code)).toEqual([
      'nullable-primary-key',
    ]);
  });

  test('a comment is counted in UTF-16 units', () => {
    const named = (name: string) =>
      codes(
        ddlModel({
          entities: [table('t', [typed('c', { base: 'integer' })], { name })],
        }),
      );
    expect(named('가'.repeat(3750))).toEqual([]);
    expect(named('😀'.repeat(1876))).toEqual([
      ['comment-too-long', 'error', '/name'],
    ]);
  });

  test('NULL is written but after a type that makes its values or says it', () => {
    const raw = (id: string, type: string) =>
      typed(
        id,
        { base: 'integer' },
        {
          physical: { name: id, types: { sqlserver: type } },
        },
      );
    const { text } = exportDdl(
      ddlModel({
        entities: [
          table('t', [
            raw('a', 'int IDENTITY(1,1)'),
            raw('b', 'int NOT NULL'),
            raw('c', 'money'),
          ]),
        ],
      }),
      sqlserver,
    );
    expect(text).toContain(
      '[a] int IDENTITY(1,1),\n  [b] int NOT NULL,\n  [c] money NULL\n',
    );
  });

  test('names: brackets, # and 128 UTF-16 units, compared without case and width', () => {
    const { identifierProblem, nameKey } = sqlserver;
    expect(identifierProblem('#t', 'table')).toMatch(/temporary/);
    expect(identifierProblem('#k', 'foreignKey')).toMatch(/constraint/);
    expect(identifierProblem('#i', 'index')).toBeUndefined();
    expect(identifierProblem('#c', 'column')).toBeUndefined();
    expect(identifierProblem('😀'.repeat(64), 'column')).toBeUndefined();
    expect(identifierProblem('😀'.repeat(65), 'column')).toMatch(/UTF-16/);
    for (const [a, b] of [
      ['Order', 'ORDER'],
      ['É', 'é'],
      ['Ａ', 'a'],
      ['あ', 'ア'],
      ['가', '가'.normalize('NFD')],
      ['a', 'a '],
      ['ｱ', 'ア'],
      ['ß', 'ss'],
      ['Æ', 'ae'],
      ['ﬁ', 'fi'],
      ['ς', 'σ'],
      ['😀', '😁'],
    ] as const) {
      expect(nameKey(a), `${a} ${b}`).toBe(nameKey(b));
    }
    expect(nameKey('é')).not.toBe(nameKey('e'));
  });

  test('a foreign key and a table share the names of a schema', () => {
    const model = ddlModel({
      entities: [
        table('p', [typed('id', { base: 'integer' }, { nullable: false })], {
          keys: [
            {
              id: 'pk',
              kind: 'primary',
              attributes: ['id'],
              physical: { name: 'Q' },
            },
          ],
        }),
        table('q', [typed('a', { base: 'integer' })]),
      ],
    });
    expect(codes(model).map(([code]) => code)).toContain('duplicate-name');
  });

  test('schemas to make: not dbo; the statement is a batch of its own', () => {
    const at = (id: string, schema: string) =>
      table(id, [typed('a', { base: 'integer' })], {
        physical: { name: id, schema },
      });
    expect(
      ddlPrerequisites(
        ddlModel({ entities: [at('a', 'dbo'), at('b', "s]'x")] }),
        sqlserver,
      ),
    ).toEqual({
      schemas: ["s]'x"],
      types: [],
      sql: "IF SCHEMA_ID(N's]''x') IS NULL EXEC(N'CREATE SCHEMA [s]]''x]');\n",
    });
  });
});

describe('한 테이블에 이르는 연쇄 경로 하나', () => {
  const linked = (
    links: [string, string, ReferentialAction?, ReferentialAction?][],
  ) => {
    const columns = new Map<string, ReturnType<typeof typed>[]>();
    const of = (id: string) => {
      const all = columns.get(id) ?? [
        typed('id', { base: 'integer' }, { nullable: false }),
      ];
      columns.set(id, all);
      return all;
    };
    const relationships = links.map(([parent, child, del, upd], i) => {
      of(parent);
      of(child).push(
        typed(
          `f${i}`,
          { base: 'integer' },
          {
            rolenamed: true,
            migratedFrom: migratedFrom(`r${i}`, 'id'),
          },
        ),
      );
      return relationship(`r${i}`, parent, child, {
        referentialIntegrity: {
          ...(del && { parentDelete: del }),
          ...(upd && { parentUpdate: upd }),
        },
      });
    });
    return ddlModel({
      entities: [...columns].map(([id, all]) =>
        table(id, all, { keys: primaryKey('id') }),
      ),
      relationships,
    });
  };

  test('the second way to a table is written as NO ACTION, with a warning', () => {
    // a → b → c and a → c; foreign keys go by child, then name: b_r0, c_r1, c_r2.
    const model = linked([
      ['a', 'b', 'cascade'],
      ['b', 'c', 'cascade'],
      ['a', 'c', 'cascade'],
    ]);
    const { issues, text } = exportDdl(model, sqlserver);
    expect(issues).toEqual([
      {
        code: 'referential-action-limited',
        severity: 'warning',
        file: 'relationships/r2.yaml',
        path: '/referentialIntegrity/parentDelete',
        message:
          'relationship "r2": sqlserver lets a delete or an update reach a table by one path only; ON DELETE CASCADE is exported as NO ACTION',
      },
    ]);
    expect(text.match(/ON DELETE CASCADE/g)).toHaveLength(2);
    expect(text).toContain(
      '[c_r2] FOREIGN KEY ([f2])\n  REFERENCES [dbo].[a] ([id])\n  ON DELETE NO ACTION;',
    );
    expect(exportDdl(model, ddlDialects.postgresql).issues).toEqual([]);
  });

  test('SET DEFAULT over a NOT NULL column needs a default', () => {
    const model = (more: object) => {
      const made = structuredClone(linked([['a', 'b', 'set-default']]));
      const child = made.entities[1]!.data.attributes[1]!;
      Object.assign(child, more);
      return codes(made);
    };
    expect(model({})).toEqual([]);
    expect(model({ nullable: false, default: 1 })).toEqual([]);
    expect(model({ nullable: false })).toEqual([
      ['unsupported-action', 'error', '/referentialIntegrity/parentDelete'],
    ]);
  });

  test('a table to itself has none; the delete is kept before the update', () => {
    expect(codes(linked([['a', 'a', 'cascade', 'set-null']]))).toEqual([
      [
        'referential-action-limited',
        'warning',
        '/referentialIntegrity/parentDelete',
      ],
      [
        'referential-action-limited',
        'warning',
        '/referentialIntegrity/parentUpdate',
      ],
    ]);
    // An update of `a` already comes to `c`: only the second key's update is left out.
    expect(
      codes(
        linked([
          ['a', 'c', 'none', 'cascade'],
          ['a', 'c', 'cascade', 'cascade'],
        ]),
      ),
    ).toEqual([
      [
        'referential-action-limited',
        'warning',
        '/referentialIntegrity/parentUpdate',
      ],
    ]);
  });

  test('a changed row goes on as an update, not as a delete', () => {
    const paths = new CascadePaths();
    expect(paths.add('b', 'a', { onDelete: 'SET NULL' })).toBe(true);
    expect(paths.add('c', 'b', { onDelete: 'CASCADE' })).toBe(true);
    // Deleting `a` changes `b`, which deletes nothing of `c`: one way still.
    expect(paths.add('c', 'a', { onDelete: 'CASCADE' })).toBe(true);
    // An update of `b` would go on to `c`.
    expect(paths.add('c', 'b', { onUpdate: 'CASCADE' })).toBe(false);
  });
});
