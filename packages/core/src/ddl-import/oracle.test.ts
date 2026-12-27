import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { ddlDialects } from '../ddl/dialects/index.js';
import { exportDdl } from '../ddl/export.js';
import { importDdl } from './import.js';
import { splitStatements } from './statements.js';

/** Reading Oracle's DDL (`docs/specs/ddl-oracle-import.md`). */

const read = (path: string) =>
  readFileSync(new URL(path, import.meta.url), 'utf8');
const { oracle } = ddlDialects;

const run = (text: string) => {
  const result = importDdl(text, 'oracle', {
    subjectAreas: false,
    modelId: 'shop',
  });
  return {
    ...result,
    lines: result.issues.map(
      ({ line, column, message, code }) =>
        `${line}:${column} ${message} [${code}]`,
    ),
  };
};
const attribute = (definition: string) => {
  const { model, lines } = run(`CREATE TABLE t (c ${definition})`);
  expect(lines, definition).toEqual([]);
  return model!.entities[0]!.data.attributes[0]!;
};
const kinds = (text: string) =>
  [...splitStatements(text, 'oracle')].map((one) =>
    one.type === 'read'
      ? one.read
      : one.type === 'unsupported'
        ? one.label
        : one.type,
  );

describe('왕복', () => {
  test('the exported DDL of the example comes back byte for byte', () => {
    const golden = read('../ddl/golden/shop.oracle.sql');
    const { model, lines, counts } = run(golden);
    expect(lines).toEqual([]);
    expect(counts).toMatchObject({ entities: 10, relationships: 12 });
    expect(exportDdl(model!, oracle).text).toBe(golden);
  });

  test('what DBMS_METADATA gives of it is the same, but for its schema', () => {
    const golden = read('../ddl/golden/shop.oracle.sql');
    const { model, lines } = run(read('./fixtures/shop.oracle-metadata.sql'));
    expect(lines).toEqual([]);
    const { text, issues } = exportDdl(model!, oracle);
    expect(issues).toEqual([]);
    const sorted = (ddl: string) =>
      ddl
        .replaceAll('"SHOP".', '')
        // The server says what it fills in.
        .replaceAll('timestamp(6)', 'timestamp')
        .split('\n\n')
        .sort();
    expect(sorted(text)).toEqual(sorted(golden));
  });

  test.each([
    "date DEFAULT DATE '2024-01-05'",
    "date DEFAULT TO_DATE('2024-01-05 10:20:30', 'YYYY-MM-DD HH24:MI:SS')",
    "timestamp DEFAULT TIMESTAMP '2024-01-05 10:20:30.5 +09:00'",
    "interval day(1) to second(6) DEFAULT INTERVAL '0 09:30:00' DAY TO SECOND(9)",
    "clob DEFAULT TO_CLOB('a') || TO_CLOB('b')",
    "raw(3) DEFAULT (HEXTORAW('AB'))",
    'timestamp DEFAULT (SYSTIMESTAMP)',
    'date DEFAULT (SYSDATE + 1)',
    'number(9,2) DEFAULT -1.5',
    "varchar2(9 char) DEFAULT 'it''s' NOT NULL",
  ])('a default: %s', (definition) => {
    const text = `CREATE TABLE "T" ("C" ${definition})`;
    const once = exportDdl(run(text).model!, oracle).text;
    expect(once.replace(/\s+/g, ' ')).toContain(
      `"C" ${definition.replace("TO_CLOB('a') || TO_CLOB('b')", "'ab'")} )`,
    );
    expect(exportDdl(run(once).model!, oracle).text).toBe(once);
  });
});

describe('문장', () => {
  test('without a semicolon a statement ends where the next one starts', () => {
    expect(
      kinds(`
  CREATE TABLE "A"."T" ("X" NUMBER)

  CREATE UNIQUE INDEX "A"."I" ON "A"."T" ("X")
   COMMENT ON COLUMN "A"."T"."X" IS '주석
  CREATE TABLE no (x number)'
   COMMENT ON TABLE "A"."T"  IS 'c'
  GRANT SELECT,
  ALTER, UPDATE ON "A"."T" TO "B" WITH
  GRANT OPTION
  ALTER TABLE "A"."T" ADD CHECK (x > 0) ENABLE
`),
    ).toEqual([
      'create-table',
      'create-index',
      'comment-on',
      'comment-on',
      'ignored',
      'alter-table',
    ]);
  });

  test('PL/SQL ends at its slash, or before the next statement', () => {
    expect(
      kinds(`
create or replace editionable trigger t before insert on a for each row
declare
  n number;
begin
  select 1 into n from dual;
  if n / 2
  > 1 then n := 1; end if;
end;
/
create table a (x number);
CREATE OR REPLACE PACKAGE BODY p AS
  PROCEDURE q IS BEGIN NULL; END;
END;
ALTER TRIGGER "A"."T" ENABLE
begin execute immediate 'create table no (x number)'; end;
/
create type body b as member function f return number is begin return 1; end; end;
/
create table b (x number)
/
create or replace force editionable view v as select 1 x from dual;
`),
    ).toEqual([
      'CREATE TRIGGER',
      'create-table',
      'CREATE PACKAGE',
      'ignored',
      'ignored',
      'CREATE TYPE',
      'create-table',
      'CREATE VIEW',
    ]);
  });

  test('the commands of SQL*Plus are lines of their own', () => {
    const { lines, counts } = run(`SET DEFINE OFF
set constraints all deferred;
PROMPT it's a table
REM don't
@@other.sql
exec dbms_stats.gather_schema_stats('A')
WHENEVER SQLERROR EXIT
CREATE TABLE t (x number);
spool off
`);
    expect(lines).toEqual([]);
    expect(counts.statements).toEqual({
      imported: 1,
      ignored: 8,
      unsupported: 0,
      unparsed: 0,
    });
  });

  test('CURRENT_SCHEMA is the schema of the names after it', () => {
    const { model, lines } = run(`ALTER SESSION SET CURRENT_SCHEMA = hr;
CREATE TABLE t (x number);
COMMENT ON TABLE hr.t IS '표';`);
    expect(lines).toEqual([]);
    expect(model!.entities[0]!.data).toMatchObject({
      name: '표',
      physical: { schema: 'HR', name: 'T' },
    });
  });

  test('what makes no table is told, and its comments are not', () => {
    expect(
      run(`CREATE TABLE t (x number);
CREATE GLOBAL TEMPORARY TABLE g (x number) ON COMMIT DELETE ROWS;
CREATE TABLE c AS SELECT * FROM t;
CREATE MATERIALIZED VIEW m AS SELECT * FROM t;
COMMENT ON COLUMN c.x IS 'c';
COMMENT ON TABLE m IS 'm';
RENAME t TO u;`).lines,
    ).toEqual([
      '2:1 CREATE TEMPORARY TABLE is not imported [unsupported-statement]',
      '3:1 CREATE TABLE … AS is not imported [unsupported-statement]',
      '4:1 CREATE MATERIALIZED VIEW is not imported [unsupported-statement]',
      '7:1 RENAME is not imported [unsupported-statement]',
    ]);
  });
});

describe('이름과 글', () => {
  test('a bare name is in capitals, a quoted one as written', () => {
    const { model, lines } = run(`CREATE TABLE emp (id number, "Mixed" number);
CREATE TABLE "emp" (id number);
COMMENT ON COLUMN EMP."ID" IS '사번';
CREATE TABLE 사원 (이름a varchar2(9), x# number, y$ number);`);
    expect(lines).toEqual([]);
    expect(
      model!.entities.map(({ data }) => [
        data.physical!.name,
        ...data.attributes.map(({ physical }) => physical!.name),
      ]),
    ).toEqual([
      ['EMP', 'ID', 'Mixed'],
      ['emp', 'ID'],
      ['사원', '이름A', 'X#', 'Y$'],
    ]);
  });

  test("q'[…]' and N'…' are texts", () => {
    expect(attribute("varchar2(20) default q'[it's]'").default).toBe("it's");
    expect(attribute("varchar2(20) default nq'!a'b!'").default).toBe("a'b");
    expect(attribute("varchar2(20) default N'가'").default).toBe('가');
  });
});

describe('컬럼', () => {
  test.each([
    ['NUMBER(10,0)', { base: 'integer' }, undefined],
    ['NUMBER(19)', { base: 'decimal', precision: 19 }, undefined],
    ['NUMBER(8, 2)', { base: 'decimal', precision: 8, scale: 2 }, undefined],
    ['NUMBER', { base: 'decimal' }, undefined],
    ['NUMBER(*,0)', { base: 'integer' }, 'NUMBER(*,0)'],
    ['INTEGER', { base: 'integer' }, 'INTEGER'],
    ['VARCHAR2(20 CHAR)', { base: 'string', length: 20 }, undefined],
    // In bytes.
    ['VARCHAR2(20)', { base: 'string', length: 20 }, 'VARCHAR2(20)'],
    ['CHAR(3)', { base: 'string', length: 3 }, 'CHAR(3)'],
    ['CHAR', { base: 'string', length: 1 }, 'CHAR'],
    ['NVARCHAR2(9)', { base: 'string', length: 9 }, 'NVARCHAR2(9)'],
    ['CLOB', { base: 'string' }, undefined],
    ['BLOB', { base: 'binary' }, undefined],
    ['RAW(16)', { base: 'binary', length: 16 }, undefined],
    ['LONG RAW', { base: 'binary' }, 'LONG RAW'],
    ['DATE', { base: 'date' }, undefined],
    ['TIMESTAMP (3)', { base: 'datetime', precision: 3 }, undefined],
    ['TIMESTAMP(0)', { base: 'datetime' }, 'TIMESTAMP(0)'],
    [
      'TIMESTAMP (6) WITH TIME ZONE',
      { base: 'datetime', precision: 6 },
      'TIMESTAMP (6) WITH TIME ZONE',
    ],
    [
      'INTERVAL DAY (1) TO SECOND (6)',
      { base: 'time', precision: 6 },
      undefined,
    ],
    ['INTERVAL YEAR TO MONTH', undefined, 'INTERVAL YEAR TO MONTH'],
    ['BINARY_DOUBLE', { base: 'float' }, undefined],
    ['FLOAT(126)', { base: 'float', precision: 126 }, undefined],
    ['FLOAT', { base: 'float' }, 'FLOAT'],
    ['"MDSYS"."SDO_GEOMETRY"', undefined, '"MDSYS"."SDO_GEOMETRY"'],
    [
      'VARCHAR2(9 CHAR) COLLATE "USING_NLS_COMP"',
      { base: 'string', length: 9 },
      undefined,
    ],
    ['AS (1 + 2)', undefined, 'AS (1 + 2)'],
    [
      'NUMBER GENERATED ALWAYS AS ("A"*2) VIRTUAL',
      { base: 'decimal' },
      'NUMBER GENERATED ALWAYS AS ("A"*2) VIRTUAL',
    ],
  ])('%s', (text, type, own) => {
    const { type: got, physical } = attribute(text);
    expect(got).toEqual(type);
    expect(physical!.types?.oracle).toBe(own);
  });

  test('an identity keeps only the options that say something', () => {
    const own = (text: string) => attribute(text).physical!.types!.oracle;
    expect(
      own(
        'NUMBER(19,0) GENERATED BY DEFAULT ON NULL AS IDENTITY MINVALUE 1 MAXVALUE 9999999999999999999999999999 INCREMENT BY 1 START WITH 1 CACHE 20 NOORDER NOCYCLE NOKEEP NOSCALE NOT NULL ENABLE',
      ),
    ).toBe('NUMBER(19,0) GENERATED BY DEFAULT ON NULL AS IDENTITY');
    expect(own('number generated as identity (start with 5 nocache)')).toBe(
      'number generated as identity ( START WITH 5 NOCACHE )',
    );
    expect(attribute('number generated as identity').nullable).toBe(false);
  });

  test('constraints and their state', () => {
    const { model, lines } = run(`CREATE TABLE p (
  id number(10) CONSTRAINT nn NOT NULL ENABLE CONSTRAINT pk PRIMARY KEY USING INDEX PCTFREE 10 STORAGE (INITIAL 1) TABLESPACE "U" ENABLE,
  a varchar2(3 char) DEFAULT 'x' NOT NULL DISABLE UNIQUE RELY DISABLE NOVALIDATE,
  b number(10) CHECK (b > 0) ENABLE,
  c number DEFAULT ON NULL 0,
  CONSTRAINT fk FOREIGN KEY (b) REFERENCES p ON DELETE SET NULL DISABLE
) ORGANIZATION INDEX`);
    expect(lines).toEqual([
      '3:43 column "P"."A": a disabled NOT NULL is not imported [constraint-ignored]',
      '3:51 a unique key of table "P": DISABLE is not imported [option-ignored]',
      '4:16 table "P": a CHECK constraint is not imported [constraint-ignored]',
      '5:12 column "P"."C": ON NULL of its DEFAULT is not imported [option-ignored]',
      '6:3 foreign key "FK" of table "P": DISABLE is not imported [option-ignored]',
    ]);
    const { data } = model!.entities[0]!;
    expect(data.attributes.map(({ nullable }) => nullable)).toEqual([
      false,
      undefined,
      undefined,
      false,
    ]);
    expect(data.keys!.map(({ physical }) => physical?.name)).toEqual([
      'PK',
      undefined,
    ]);
    expect(model!.relationships[0]!.data).toMatchObject({
      referentialIntegrity: { parentDelete: 'set-null' },
    });
  });

  test('a sequence in a default is needed first', () => {
    for (const value of ['s.nextval', '"A"."S"."NEXTVAL"']) {
      expect(run(`CREATE TABLE t (c number DEFAULT ${value})`).lines).toEqual([
        expect.stringContaining('[sequence-not-imported]'),
      ]);
    }
  });

  test('a text a session reads in its own format stays an expression', () => {
    expect(attribute("date default '01-JAN-24'").default).toEqual({
      expression: "'01-JAN-24'",
    });
  });
});

describe('ALTER와 인덱스', () => {
  test('ADD and MODIFY, with and without brackets', () => {
    const { model, lines } = run(`CREATE TABLE t (
  id number(10) generated always as identity, a varchar2(5 char) default 'x' not null, b number, c number);
ALTER TABLE t ADD (d number(10) not null, e date default sysdate);
ALTER TABLE t ADD f clob ADD CONSTRAINT pk PRIMARY KEY (id) MODIFY b NOT NULL;
ALTER TABLE t MODIFY (a varchar2(9 char) null, c default 3, id number(12));
ALTER TABLE t MODIFY (c generated by default as identity);
ALTER TABLE t ENABLE ROW MOVEMENT;
ALTER TABLE t MODIFY CONSTRAINT pk RELY;
ALTER TABLE t DROP COLUMN f;
ALTER TABLE t RENAME COLUMN a TO z;`);
    expect(lines).toEqual([
      '9:15 ALTER TABLE "T": DROP COLUMN is not imported [unsupported-alter]',
      '10:15 ALTER TABLE "T": RENAME COLUMN is not imported [unsupported-alter]',
    ]);
    const { data } = model!.entities[0]!;
    expect(data.keys).toHaveLength(1);
    expect(
      data.attributes.map((one) => [
        one.physical!.name,
        one.physical!.types?.oracle ?? one.type,
        one.nullable,
        one.default,
      ]),
    ).toEqual([
      ['ID', 'number(12) generated always as identity', false, undefined],
      ['A', { base: 'string', length: 9 }, undefined, 'x'],
      ['B', { base: 'decimal' }, false, undefined],
      ['C', 'number generated by default as identity', false, undefined],
      ['D', { base: 'integer' }, false, undefined],
      ['E', { base: 'date' }, undefined, { expression: 'sysdate' }],
      ['F', { base: 'string' }, undefined, undefined],
    ]);
  });

  test('the index a key uses is not another key', () => {
    const { model, lines } =
      run(`CREATE TABLE a.t (id number, x number, y number, z clob);
CREATE UNIQUE INDEX a.pk_ix ON a.t (id);
CREATE UNIQUE INDEX a.ux ON a.t (x, y);
CREATE INDEX a.ix ON a.t (y) TABLESPACE u;
CREATE INDEX a.fx ON a.t (UPPER(y));
CREATE BITMAP INDEX a.bx ON a.t (x DESC) LOCAL;
CREATE UNIQUE INDEX "A"."SYS_IL0000074662C00012$$" ON "A"."T" LOCAL;
ALTER TABLE a.t ADD CONSTRAINT pk PRIMARY KEY (id) USING INDEX a.pk_ix;`);
    expect(lines).toEqual([
      '5:1 key "FX" of table "A.T": not imported: it has an expression [index-skipped]',
      '6:1 key "BX" of table "A.T": BITMAP is not imported [option-ignored]',
      '6:1 key "BX" of table "A.T": DESC is not imported [option-ignored]',
    ]);
    expect(
      model!.entities[0]!.data.keys!.map(({ kind, physical }) => [
        kind,
        physical!.name,
      ]),
    ).toEqual([
      ['primary', 'PK'],
      ['alternate', 'UX'],
      ['inversion', 'IX'],
      ['inversion', 'BX'],
    ]);
  });
});

describe('리뷰에서 나온 것', () => {
  const types = (text: string) => {
    const { model, lines } = run(text);
    return [
      lines,
      model!.entities[0]!.data.attributes.map(
        ({ physical, type }) => physical!.types?.oracle ?? type,
      ),
    ];
  };

  test('MODIFY without a type keeps the type', () => {
    expect(
      types(`CREATE TABLE t (a varchar2(5 char), b number(5) INVISIBLE, c number(6) generated always as identity,
  d number generated always as (b * 2) virtual, e varchar2(5 char));
ALTER TABLE t MODIFY (a INVISIBLE, b VISIBLE, c DROP IDENTITY, d GENERATED ALWAYS AS (b * 3) VIRTUAL);
ALTER TABLE t MODIFY (e ENCRYPT USING 'AES192');
ALTER TABLE t MODIFY a varchar2(7 char);`),
    ).toEqual([
      [
        '4:23 ALTER TABLE "T": MODIFY … ENCRYPT is not imported [unsupported-alter]',
      ],
      [
        'varchar2(7 char) INVISIBLE',
        { base: 'decimal', precision: 5 },
        { base: 'decimal', precision: 6 },
        'number GENERATED ALWAYS AS (b * 3) VIRTUAL',
        { base: 'string', length: 5 },
      ],
    ]);
  });

  test('PERIOD FOR and SCOPE FOR are no columns, SUPPLEMENTAL may be one', () => {
    expect(
      types(`CREATE TABLE t (s date, supplemental number(5), PERIOD FOR vt (s, e), SCOPE FOR (r) IS hr.x, SUPPLEMENTAL LOG DATA (ALL) COLUMNS);
ALTER TABLE t ADD PERIOD FOR "V2"("S","E");`),
    ).toEqual([
      [
        '1:49 table "T": PERIOD FOR is not imported [option-ignored]',
        '1:71 table "T": SCOPE FOR is not imported [option-ignored]',
        '2:19 table "T": PERIOD FOR is not imported [option-ignored]',
      ],
      [{ base: 'date' }, { base: 'decimal', precision: 5 }],
    ]);
  });

  test('a nested table is not CREATE TABLE … AS', () => {
    expect(
      types(
        'CREATE TABLE t (n "A"."NT") NESTED TABLE "N" STORE AS "NN" ((PRIMARY KEY (x))) RETURN AS VALUE',
      ),
    ).toEqual([[], ['"A"."NT"']]);
  });

  test('indexes that a plain one or its name cannot stand for', () => {
    const { model, lines } =
      run(`CREATE TABLE t (a number, b clob, c number, CONSTRAINT pk_a PRIMARY KEY (a) USING INDEX (CREATE UNIQUE INDEX ix1 ON t (a)));
CREATE INDEX ctx ON t (b) INDEXTYPE IS CTXSYS.CONTEXT;
CREATE INDEX pk_a ON t (c);
CREATE INDEX d ON t (a DESC);`);
    expect(lines).toEqual([
      '2:1 key "CTX" of table "T": not imported: it is a domain index [index-skipped]',
      '3:1 key "PK_A" of table "T": its name is not imported: a key of the schema is exported with an index of that name [option-ignored]',
      '4:1 key "D" of table "T": DESC is not imported [option-ignored]',
    ]);
    const { text, issues } = exportDdl(model!, oracle);
    expect(issues.filter(({ severity }) => severity === 'error')).toEqual([]);
    expect(text).not.toBe('');
  });

  test('SET UNUSED and a disabled constraint are told', () => {
    expect(
      run(`CREATE TABLE t (a number, b number);
ALTER TABLE t SET UNUSED (a);
ALTER TABLE t DISABLE CONSTRAINT pk;
ALTER TABLE t DISABLE ROW MOVEMENT;`).lines,
    ).toEqual([
      '2:15 ALTER TABLE "T": SET UNUSED is not imported [unsupported-alter]',
      '3:15 ALTER TABLE "T": DISABLE CONSTRAINT is not imported [unsupported-alter]',
    ]);
  });
});

test.each([
  'CREATE TABLE t (x number',
  "CREATE TABLE t (x varchar2(3) default 'a",
  "CREATE TABLE t (x varchar2(3) default q'[a')",
  'ALTER TABLE t',
  'ALTER TABLE t ADD',
  'ALTER TABLE t MODIFY ()',
  'CREATE TABLE t (x number generated)',
  'CREATE TABLE t (x number generated as identity (start))',
  'CREATE TABLE t (x number default on null)',
  'CREATE INDEX ON t (x)',
  'ALTER SESSION SET CURRENT_SCHEMA',
  'COMMENT ON TABLE t IS',
  '/',
  "q'",
])('a broken text does not throw: %s', (text) => {
  expect(run(`${text}`).model).toBeUndefined();
  expect(run(`CREATE TABLE ok (a number);\n${text}`).model).toBeDefined();
});

test('a long text is read in time linear in it', () => {
  const steps = (n: number) => {
    const text = 'CREATE TABLE t (x number)\n'.repeat(n);
    const from = performance.now();
    run(text);
    return performance.now() - from;
  };
  steps(2000);
  expect(steps(20000)).toBeLessThan(Math.max(steps(2000), 20) * 60);
});
