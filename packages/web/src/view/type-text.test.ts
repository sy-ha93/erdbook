import {
  createMemoryFileSystem,
  loadModel,
  type ReadonlyModel,
} from '@erdbook/core';
import { describe, expect, test } from 'vitest';
import { example, lines } from '../testing/example';
import type { Attribute } from './names';
import {
  domainChoices,
  parseTypeText,
  TYPE_TEXT_ERROR,
  typeEditText,
} from './type-text';

const read = async (files: Record<string, string>): Promise<ReadonlyModel> =>
  (await loadModel(createMemoryFileSystem(files), '')).model;

const attributeOf = (model: ReadonlyModel, entity: string, id: string) => {
  const found = model.entities
    .find((item) => item.data.id === entity)
    ?.data.attributes.find((item) => item.id === id);
  if (found === undefined) throw new Error(`no ${entity}.${id}`);
  return found;
};

/**
 * The example with a second dictionary: `code2` is also named 번호, and
 * `code3` is named `code`, the ID of a first-dictionary domain.
 */
const withSecondDictionary = () => ({
  ...example(),
  'dictionary/zz.yaml': lines(
    'domains:',
    '  - id: code2',
    '    name: 번호',
    '    type:',
    '      base: integer',
    '  - id: code3',
    '    name: code',
    '    type:',
    '      base: integer',
  ),
});

describe('타입 칸의 문법 (FR-13, AC-08, 부록 C.3)', () => {
  test('an empty text clears the domain and the type', async () => {
    const model = await read(example());
    expect(parseTypeText(model, '')).toEqual({ kind: 'clear' });
    expect(parseTypeText(model, '   ')).toEqual({ kind: 'clear' });
  });

  test('a domain name wins, the first in dictionary order when two share it', async () => {
    const model = await read(withSecondDictionary());
    expect(parseTypeText(model, '번호')).toEqual({
      kind: 'domain',
      domain: 'number',
    });
    expect(parseTypeText(model, ' 금액 ')).toEqual({
      kind: 'domain',
      domain: 'amount',
    });
  });

  test('a domain ID when no name matches, before the logical bases', async () => {
    const model = await read(example());
    expect(parseTypeText(model, 'amount')).toEqual({
      kind: 'domain',
      domain: 'amount',
    });
    // `date` and `datetime` are domain IDs of the example: the domain wins over the base.
    expect(parseTypeText(model, 'date')).toEqual({
      kind: 'domain',
      domain: 'date',
    });
  });

  test('a name match in any dictionary beats an ID match', async () => {
    const model = await read(withSecondDictionary());
    // `code` is the ID of the first dictionary's domain and the name of `code3`.
    expect(parseTypeText(model, 'code')).toEqual({
      kind: 'domain',
      domain: 'code3',
    });
  });

  test('the eleven bases without arguments', async () => {
    const model = await read(tinyDictionaryless());
    for (const base of [
      'string',
      'integer',
      'decimal',
      'float',
      'boolean',
      'date',
      'time',
      'datetime',
      'binary',
      'json',
      'uuid',
    ]) {
      expect(parseTypeText(model, base)).toEqual({
        kind: 'type',
        type: { base },
      });
    }
  });

  test('string and binary take a length only', async () => {
    const model = await read(example());
    expect(parseTypeText(model, 'string(100)')).toEqual({
      kind: 'type',
      type: { base: 'string', length: 100 },
    });
    expect(parseTypeText(model, 'binary(16)')).toEqual({
      kind: 'type',
      type: { base: 'binary', length: 16 },
    });
    expect(parseTypeText(model, 'string(10,2)')).toEqual({ kind: 'invalid' });
    expect(parseTypeText(model, 'binary(1, 1)')).toEqual({ kind: 'invalid' });
  });

  test('decimal takes a precision and a scale, the scale may be 0', async () => {
    const model = await read(example());
    expect(parseTypeText(model, 'decimal(12)')).toEqual({
      kind: 'type',
      type: { base: 'decimal', precision: 12 },
    });
    expect(parseTypeText(model, 'decimal(12,2)')).toEqual({
      kind: 'type',
      type: { base: 'decimal', precision: 12, scale: 2 },
    });
    expect(parseTypeText(model, 'decimal(12, 0)')).toEqual({
      kind: 'type',
      type: { base: 'decimal', precision: 12, scale: 0 },
    });
  });

  test('float, time and datetime take a precision only', async () => {
    const model = await read(tinyDictionaryless());
    for (const base of ['float', 'time', 'datetime']) {
      expect(parseTypeText(model, `${base}(6)`)).toEqual({
        kind: 'type',
        type: { base, precision: 6 },
      });
      expect(parseTypeText(model, `${base}(6,2)`)).toEqual({ kind: 'invalid' });
    }
  });

  test('integer, boolean, date, json and uuid take no arguments', async () => {
    const model = await read(tinyDictionaryless());
    for (const base of ['integer', 'boolean', 'date', 'json', 'uuid']) {
      expect(parseTypeText(model, `${base}(1)`)).toEqual({ kind: 'invalid' });
      expect(parseTypeText(model, `${base}(1,1)`)).toEqual({
        kind: 'invalid',
      });
    }
  });

  test('numbers are at least 1 (a scale at least 0) and safe integers', async () => {
    const model = await read(example());
    expect(parseTypeText(model, 'string(0)')).toEqual({ kind: 'invalid' });
    expect(parseTypeText(model, 'decimal(0,0)')).toEqual({ kind: 'invalid' });
    expect(parseTypeText(model, 'string(9007199254740991)')).toEqual({
      kind: 'type',
      type: { base: 'string', length: 9007199254740991 },
    });
    expect(parseTypeText(model, 'string(9007199254740992)')).toEqual({
      kind: 'invalid',
    });
    expect(parseTypeText(model, 'decimal(5,9007199254740992)')).toEqual({
      kind: 'invalid',
    });
  });

  test('anything else is invalid', async () => {
    const model = await read(example());
    for (const text of [
      'varchar(10) not null',
      'nope',
      'string()',
      'string(-1)',
      'string(1.5)',
      'string (10)',
      'decimal(1,2,3)',
      'string(10',
      '없는도메인',
    ]) {
      expect(parseTypeText(model, text), text).toEqual({ kind: 'invalid' });
    }
    expect(TYPE_TEXT_ERROR).toBe(
      '타입을 읽지 못했습니다. 예: varchar(100), bigint, decimal(12,2), 또는 도메인 이름',
    );
  });

  test('the opening text is the logical notation, and parses back to the same thing', async () => {
    const model = await read(example());
    const cases: [string, string, string][] = [
      ['order', 'ord_no', '번호'],
      ['order', 'total_amt', '금액'],
      ['address', 'addr', 'string(200)'],
      ['product', 'spec', 'json'],
    ];
    for (const [entity, id, text] of cases) {
      const attribute = attributeOf(model, entity, id);
      expect(typeEditText(model, attribute)).toBe(text);
      const parsed = parseTypeText(model, text);
      if (attribute.domain !== undefined) {
        expect(parsed).toEqual({ kind: 'domain', domain: attribute.domain });
      } else {
        expect(parsed).toEqual({ kind: 'type', type: attribute.type });
      }
    }
    const bare: Attribute = { id: 'x', name: 'x' };
    expect(typeEditText(model, bare)).toBe('');
    const lost: Attribute = { id: 'x', name: 'x', domain: 'nowhere' };
    expect(typeEditText(model, lost)).toBe('nowhere');
  });

  test('a SQL Server model keeps its own types, and what the logical type says is not written', async () => {
    const files = tinyDictionaryless();
    const model = async (targets: string) =>
      read({
        ...files,
        'model.yaml': files['model.yaml']!.replace(
          /targets:\n(?: +-? .*\n)+/,
          targets,
        ),
      });
    const only = await model('targets:\n  - dbms: sqlserver\n');
    const of = (type: object, text?: string) => ({
      kind: 'type',
      type,
      ...(text === undefined ? {} : { types: { sqlserver: text } }),
    });
    for (const [text, edit] of [
      ['bigint', of({ base: 'integer' }, 'bigint')],
      [
        'BIGINT identity(1, 1)',
        of({ base: 'integer' }, 'bigint identity(1, 1)'),
      ],
      ['int', of({ base: 'integer' })],
      ['nvarchar(50)', of({ base: 'string', length: 50 })],
      ['nvarchar(max)', of({ base: 'string' })],
      ['varchar(50)', of({ base: 'string', length: 50 }, 'varchar(50)')],
      ['datetime2(3)', of({ base: 'datetime', precision: 3 })],
      ['datetimeoffset', of({ base: 'datetime' }, 'datetimeoffset')],
      ['bit', of({ base: 'boolean' })],
      ['uniqueidentifier', of({ base: 'uuid' })],
      ['money', of({ base: 'decimal' }, 'money')],
      // Not a point in time there.
      ['timestamp', of({ base: 'datetime' })],
      ['bigint not null', { kind: 'invalid' }],
    ] as const) {
      expect(parseTypeText(only, text), text).toEqual(edit);
    }
    const both = await model(
      'targets:\n  - dbms: postgresql\n  - dbms: sqlserver\n',
    );
    expect(parseTypeText(both, 'varchar(50)')).toEqual(
      of({ base: 'string', length: 50 }),
    );
    expect(parseTypeText(both, 'bigint')).toEqual({
      kind: 'type',
      type: { base: 'integer' },
      types: { postgresql: 'bigint', sqlserver: 'bigint' },
    });
  });

  test('a SQLite model keeps autoincrement', async () => {
    const files = tinyDictionaryless();
    const model = await read({
      ...files,
      'model.yaml': files['model.yaml']!.replace(
        /targets:\n(?: +-? .*\n)+/,
        'targets:\n  - dbms: sqlite\n  - dbms: mysql\n',
      ),
    });
    expect(parseTypeText(model, 'INTEGER PRIMARY KEY  AUTOINCREMENT')).toEqual({
      kind: 'type',
      type: { base: 'integer' },
      types: { sqlite: 'integer autoincrement' },
    });
  });

  test('an Oracle model reads its types, and keeps those the logical type does not give', async () => {
    const files = tinyDictionaryless();
    const model = async (targets: string) =>
      read({
        ...files,
        'model.yaml': files['model.yaml']!.replace(
          /targets:\n(?: +-? .*\n)+/,
          targets,
        ),
      });
    const only = await model('targets:\n  - dbms: oracle\n');
    const of = (type: object, text?: string) => ({
      kind: 'type',
      type,
      ...(text === undefined ? {} : { types: { oracle: text } }),
    });
    for (const [text, edit] of [
      ['NUMBER', of({ base: 'decimal' })],
      ['number(15, 2)', of({ base: 'decimal', precision: 15, scale: 2 })],
      ['number(5,-2)', of({ base: 'decimal' }, 'number(5,-2)')],
      ['bigint', of({ base: 'integer' }, 'number(19)')],
      ['int', of({ base: 'integer' })],
      ['varchar2(50)', of({ base: 'string', length: 50 })],
      ['varchar2(50 CHAR)', of({ base: 'string', length: 50 })],
      [
        'varchar2(50 byte)',
        of({ base: 'string', length: 50 }, 'varchar2(50 byte)'),
      ],
      ['varchar(50)', of({ base: 'string', length: 50 })],
      ['char(1)', of({ base: 'string', length: 1 }, 'char(1)')],
      ['clob', of({ base: 'string' })],
      ['raw(16)', of({ base: 'binary', length: 16 })],
      ['timestamp(3)', of({ base: 'datetime', precision: 3 })],
      ['timestamp(0)', of({ base: 'datetime' }, 'timestamp(0)')],
      [
        'timestamp(3) with local time zone',
        of(
          { base: 'datetime', precision: 3 },
          'timestamp(3) with local time zone',
        ),
      ],
      [
        'interval day(2) to second(6)',
        of({ base: 'time' }, 'interval day(2) to second(6)'),
      ],
      ['timestamptz', of({ base: 'datetime' }, 'timestamp with time zone')],
      ['varchar2(5000)', { kind: 'invalid' }],
      ['raw(3000)', { kind: 'invalid' }],
      ['number(50)', { kind: 'invalid' }],
      ['varchar2', { kind: 'invalid' }],
      ['number with time zone', { kind: 'invalid' }],
    ] as const) {
      expect(parseTypeText(only, text), text).toEqual(edit);
    }
    const both = await model(
      'targets:\n  - dbms: postgresql\n  - dbms: oracle\n',
    );
    expect(parseTypeText(both, 'bigint')).toEqual({
      kind: 'type',
      type: { base: 'integer' },
      types: { postgresql: 'bigint', oracle: 'number(19)' },
    });
    const mysql = await model('targets:\n  - dbms: mysql\n  - dbms: oracle\n');
    const zoned = 'timestamp with time zone';
    expect(parseTypeText(mysql, zoned)).toEqual(
      of({ base: 'datetime' }, zoned),
    );
  });

  test('the datalist offers the domain names in dictionary order, once each', async () => {
    expect(domainChoices(await read(withSecondDictionary()))).toEqual([
      '번호',
      '명',
      '코드',
      '금액',
      '수량',
      '일시',
      '일자',
      '고객유형코드',
      'code',
      ...domainChoices(await read(tinyDictionaryless())),
    ]);
    expect(domainChoices(await read(tinyDictionaryless()))).toContain('bigint');
  });
});

/** The example without its dictionary: no domain shadows a base. */
function tinyDictionaryless(): Record<string, string> {
  const files = example();
  delete files['dictionary/standard.yaml'];
  return files;
}
