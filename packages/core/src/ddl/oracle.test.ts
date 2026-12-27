import { describe, expect, test } from 'vitest';
import type { DataType, ReferentialAction } from '../model/types.js';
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

const { oracle } = ddlDialects;
const run = (model: Parameters<typeof exportDdl>[0]) => {
  const { text, issues } = exportDdl(model, oracle);
  return {
    text,
    codes: issues.map(({ code, severity, path }) => [code, severity, path]),
  };
};
const int = { base: 'integer' } as const;

/** Two relationships to the same parent key, in one column. */
const twoLinks = () =>
  ddlModel({
    entities: [
      table('p', [typed('id', int, { nullable: false })], {
        keys: primaryKey('id'),
      }),
      table('c', [
        typed('x', int, {
          rolenamed: true,
          migratedFrom: [
            { relationship: 'r1', attribute: 'id' },
            { relationship: 'r2', attribute: 'id' },
          ],
        }),
      ]),
    ],
    relationships: [
      relationship('r1', 'p', 'c'),
      relationship('r2', 'p', 'c', {
        referentialIntegrity: { parentDelete: 'cascade' },
      }),
    ],
  });

describe('Oracle 내보내기', () => {
  test('the example is the golden file, with no error', async () => {
    const result = exportDdl(await exampleModel(), oracle);
    await expect(result.text).toMatchFileSnapshot('golden/shop.oracle.sql');
    expect(result.issues.filter((one) => one.severity === 'error')).toEqual([]);
    expect(result.counts).toMatchObject({ tables: 10, foreignKeys: 12 });
  });

  test.each<[DataType, string, string?]>([
    [{ base: 'string', length: 1333 }, 'varchar2(1333 char)'],
    [
      { base: 'string', length: 4000 },
      'varchar2(4000 char)',
      'type-approximated',
    ],
    [{ base: 'string', length: 4001 }, 'clob', 'type-approximated'],
    [{ base: 'string' }, 'clob'],
    [int, 'number(10)'],
    [{ base: 'decimal' }, 'number'],
    [{ base: 'decimal', precision: 5, scale: 7 }, 'number(5,7)'],
    [{ base: 'decimal', precision: 39 }, '', 'unsupported-type'],
    [{ base: 'float' }, 'binary_double'],
    [{ base: 'float', precision: 127 }, '', 'unsupported-type'],
    [{ base: 'boolean' }, 'number(1)'],
    [{ base: 'date' }, 'date'],
    [
      { base: 'time', precision: 3 },
      'interval day(1) to second(3)',
      'type-approximated',
    ],
    [{ base: 'datetime' }, 'timestamp'],
    [{ base: 'datetime', precision: 10 }, '', 'unsupported-type'],
    [{ base: 'binary', length: 2000 }, 'raw(2000)'],
    [{ base: 'binary', length: 2001 }, 'blob', 'type-approximated'],
    [{ base: 'json' }, 'clob'],
    [{ base: 'uuid' }, 'raw(16)'],
  ])('%j is %s', (type, text, code) => {
    const result = run(
      ddlModel({ entities: [table('t', [typed('a', type)])] }),
    );
    expect(result.codes.map(([one]) => one)).toEqual(
      code === undefined ? [] : [code],
    );
    if (text === '') expect(result.text).toBe('');
    else expect(result.text).toContain(`  "a" ${text}\n`);
  });

  test('a second index over the same columns is left out, with a warning, and its name is free', () => {
    const { text, codes } = run(
      ddlModel({
        entities: [
          table('t', [typed('a', int), typed('b', int)], {
            keys: [
              ...primaryKey('a')!,
              { id: 'u', kind: 'alternate', attributes: ['a'] },
              { id: 'i', kind: 'inversion', attributes: ['a', 'b'] },
              { id: 'j', kind: 'inversion', attributes: ['a', 'b'] },
              { id: 'k', kind: 'inversion', attributes: ['b', 'a'] },
            ],
          }),
        ],
      }),
    );
    expect(codes.filter(([code]) => code === 'index-not-written')).toEqual([
      ['index-not-written', 'warning', '/keys/1'],
      ['index-not-written', 'warning', '/keys/3'],
    ]);
    expect(text).toContain('CREATE INDEX "t_i" ON "t" ("a", "b")');
    expect(text).toContain('CREATE INDEX "t_k" ON "t" ("b", "a")');
    expect(text).not.toMatch(/"t_[uj]"/);
  });

  test('a foreign key to a key left out as the same as the primary one is still written', () => {
    const { text, codes } = run(
      ddlModel({
        entities: [
          table('p', [typed('a', int, { nullable: false })], {
            keys: [
              ...primaryKey('a')!,
              { id: 'u', kind: 'alternate', attributes: ['a'] },
            ],
          }),
          table('c', [
            typed('x', int, {
              rolenamed: true,
              migratedFrom: migratedFrom('r', 'a'),
            }),
          ]),
        ],
        relationships: [relationship('r', 'p', 'c', { parentKey: 'u' })],
      }),
    );
    expect(codes.filter(([, severity]) => severity === 'error')).toEqual([]);
    expect(text).toContain('REFERENCES "p" ("a")');
  });

  test.each<[ReferentialAction, string, string[]]>([
    ['cascade', '\n  ON DELETE CASCADE', ['warning']],
    ['set-null', '\n  ON DELETE SET NULL', ['warning']],
    ['restrict', '', []],
    ['none', '', []],
    ['set-default', '', ['error', 'warning']],
  ])('%s, for deletes and updates', (action, words, severities) => {
    const { text, codes } = run(
      ddlModel({
        entities: [
          table('p', [typed('id', int, { nullable: false })], {
            keys: primaryKey('id'),
          }),
          table('c', [
            typed('x', int, {
              rolenamed: true,
              migratedFrom: migratedFrom('r', 'id'),
            }),
          ]),
        ],
        relationships: [
          relationship('r', 'p', 'c', {
            referentialIntegrity: {
              parentDelete: action,
              parentUpdate: action,
            },
          }),
        ],
      }),
    );
    expect(codes.map(([, severity]) => severity).sort()).toEqual(severities);
    if (action === 'set-default') expect(text).toBe('');
    else expect(text).toContain(`REFERENCES "p" ("id")${words};`);
    expect(text).not.toContain('ON UPDATE');
  });

  test.each<[DataType | string, string, string | undefined]>([
    [
      { base: 'datetime' },
      '2024-01-01T00:00:00Z',
      "TIMESTAMP '2024-01-01 00:00:00 +00:00'",
    ],
    [
      'timestamp with time zone',
      '2024-01-01 00:00+0900',
      "TIMESTAMP '2024-01-01 00:00:00 +09:00'",
    ],
    [{ base: 'time' }, '9:30', "INTERVAL '0 09:30:00' DAY TO SECOND(9)"],
    [{ base: 'time' }, '24:00', undefined],
    [{ base: 'date' }, '20240105', undefined],
    [{ base: 'date' }, '2024-02-30', undefined],
    [{ base: 'uuid' }, 'x', undefined],
    [{ base: 'string', length: 3 }, 'abcd', undefined],
    ['varchar2(4 byte)', '가나', undefined],
    [{ base: 'binary', length: 2 }, '가', undefined],
    [{ base: 'binary' }, 'a'.repeat(2001), undefined],
  ])('%j, the default %s: %s', (type, value, literal) => {
    const column =
      typeof type === 'string'
        ? typed(
            'a',
            { base: 'string' },
            {
              default: value,
              physical: { name: 'a', types: { oracle: type } },
            },
          )
        : typed('a', type, { default: value });
    const { text, codes } = run(ddlModel({ entities: [table('t', [column])] }));
    expect(codes.some(([code]) => code === 'default-refused')).toBe(
      literal === undefined,
    );
    if (literal !== undefined) expect(text).toContain(`DEFAULT ${literal}`);
  });

  test('the default goes before the NOT NULL of a raw type', () => {
    const { text } = run(
      ddlModel({
        entities: [
          table('t', [
            typed('a', int, {
              default: 5,
              physical: { name: 'a', types: { oracle: 'number(10) NOT NULL' } },
            }),
          ]),
        ],
      }),
    );
    expect(text).toContain('"a" number(10) DEFAULT 5 NOT NULL');
  });

  test('an empty default in a primary key, and a nullable column in a unique key of two', () => {
    const { codes } = run(
      ddlModel({
        entities: [
          table(
            't',
            [
              typed('a', { base: 'string', length: 3 }, { default: '' }),
              typed('b', int),
            ],
            {
              keys: [
                ...primaryKey('a')!,
                { id: 'u', kind: 'alternate', attributes: ['a', 'b'] },
                { id: 'v', kind: 'alternate', attributes: ['b'] },
              ],
            },
          ),
        ],
      }),
    );
    expect(codes).toEqual(
      expect.arrayContaining([
        ['default-refused', 'warning', '/attributes/0/default'],
        ['nullable-unique-key', 'warning', '/keys/1'],
      ]),
    );
    expect(codes.filter(([c]) => c === 'nullable-unique-key')).toHaveLength(1);
  });

  test('a second foreign key over the same columns is left out; mysql keeps both', () => {
    const model = twoLinks();
    const { text, codes } = run(model);
    expect(text.match(/FOREIGN KEY/g)).toHaveLength(1);
    expect(codes).toContainEqual(['foreign-key-not-written', 'warning', '']);
    expect(
      exportDdl(model, ddlDialects.mysql).text.match(/FOREIGN KEY/g),
    ).toHaveLength(2);
  });

  test('a key comment, an empty NOT NULL default and a comment over 4000 bytes are told', () => {
    const { codes } = run(
      ddlModel({
        entities: [
          table(
            't',
            [
              typed(
                'a',
                { base: 'string', length: 9 },
                {
                  nullable: false,
                  default: '',
                },
              ),
              typed(
                'b',
                { base: 'string', length: 9 },
                {
                  default: '',
                  physical: { name: 'b', comment: '가'.repeat(1334) },
                },
              ),
            ],
            {
              keys: [
                {
                  id: 'i',
                  kind: 'inversion',
                  attributes: ['a'],
                  physical: { comment: 'x' },
                },
              ],
            },
          ),
        ],
      }),
    );
    expect(codes).toEqual(
      expect.arrayContaining([
        ['default-refused', 'warning', '/attributes/0/default'],
        ['key-comment-not-written', 'warning', '/keys/0/physical/comment'],
        ['comment-too-long', 'error', '/attributes/1/physical/comment'],
      ]),
    );
    expect(codes).toHaveLength(3);
  });

  test.each([
    ['a"b', true],
    ['ROWID', true],
    ['LEVEL', false],
    ['rowid', false],
    ['가'.repeat(42), false],
    ['가'.repeat(43), true],
  ])('the column name %s: refused %s', (name, refused) => {
    const { codes } = run(
      ddlModel({
        entities: [table('t', [typed('a', int, { physical: { name } })])],
      }),
    );
    expect(codes.some(([, severity]) => severity === 'error')).toBe(refused);
  });

  test('schemas are users to make, with no line for one there is none of', () => {
    const at = (schema?: string) =>
      ddlPrerequisites(
        ddlModel({
          entities: [
            table('t', [typed('a', int)], {
              physical: { name: 't', ...(schema !== undefined && { schema }) },
            }),
          ],
        }),
        oracle,
      );
    expect(at().sql).toBe('');
    expect(at('s').sql).toContain('CREATE USER "s" NO AUTHENTICATION;\n');
  });
});
