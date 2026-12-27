import { describe, expect, test } from 'vitest';
import { createEditor } from '../command/editor.js';
import { importDdl } from '../ddl-import/import.js';
import type { ReadonlyModel } from '../model/types.js';
import { cachedExampleFiles, loadFiles } from '../testing/editing.js';
import { ddlAlter } from './alter.js';

/** `docs/specs/ddl-sqlserver-alter.md`. The real server is in `testing/ddl-alter/sqlserver.dbtest.ts`. */

const read = (text: string) => {
  const { model, issues } = importDdl(text, 'sqlserver', {
    subjectAreas: false,
  });
  if (!model) throw new Error(JSON.stringify(issues));
  return model as ReadonlyModel;
};
const draft = (before: string, after: string) =>
  ddlAlter(read(before), read(after), 'sqlserver');
const typed2 = (from: string, to: string) =>
  draft(`CREATE TABLE t (a ${from})`, `CREATE TABLE t (a ${to})`);
const typed = (from: string, to: string) => {
  const { warnings, text } = draft(
    `CREATE TABLE t (a ${from})`,
    `CREATE TABLE t (a ${to})`,
  );
  return { codes: warnings.map(({ code }) => code), text };
};

test('the same model has nothing to change', async () => {
  const model = await loadFiles(cachedExampleFiles());
  expect(ddlAlter(model, model, 'sqlserver')).toMatchObject({
    statements: 0,
    commented: 0,
    warnings: [],
  });
});

test('one transaction that a failure takes back whole', () => {
  const { text } = draft('CREATE TABLE t (a int)', 'CREATE TABLE t (a bigint)');
  expect(text.slice(text.indexOf('\n\n') + 2)).toBe(`SET XACT_ABORT ON;
DECLARE @sql nvarchar(max);
BEGIN TRY
BEGIN TRANSACTION;
ALTER TABLE [dbo].[t] ALTER COLUMN [a] bigint NULL;
COMMIT;
END TRY
BEGIN CATCH
  IF @@TRANCOUNT > 0 ROLLBACK;
  THROW;
END CATCH;
`);
});

describe('what a change of type does to the values', () => {
  test.each([
    ['varchar(10)', 'varchar(20)', []],
    ['varchar(10)', 'nvarchar(max)', []],
    ['nvarchar(max)', 'nvarchar(10)', ['length-reduced']],
    // The code page may not have the letters: they become `?`.
    ['nvarchar(10)', 'varchar(10)', ['values-cut']],
    ['decimal(9,4)', 'decimal(9,2)', ['values-cut']],
    ['decimal(9,2)', 'decimal(5,2)', ['length-reduced']],
    ['datetime2', 'datetime2(7)', []],
    ['datetime2', 'datetime2(0)', ['values-cut']],
    ['datetime', 'datetime2(3)', []],
    ['datetime2', 'date', ['values-cut']],
    ['datetimeoffset', 'datetime2', ['values-cut']],
    ['float', 'real', ['values-cut']],
    ['money', 'int', ['values-cut']],
    ['int', 'bit', ['values-cut']],
    ['int SPARSE', 'int', []],
    ['nvarchar(10)', 'int', ['converted']],
    ['datetime', 'varchar(50)', ['converted']],
    ['int', 'varbinary(2)', ['converted']],
    ['time', 'datetime2(0)', ['converted']],
    ['date', 'datetime2', ['type-changed']],
    ['float', 'money', ['values-cut']],
    ['money', 'float', ['values-cut']],
    ['datetime2(3)', 'datetime', ['values-cut']],
    [
      'varchar(9) COLLATE Korean_Wansung_CI_AS',
      'varchar(9) COLLATE Latin1_General_CI_AS',
      ['values-cut'],
    ],
    [
      'varchar(9) COLLATE Latin1_General_CI_AS',
      'varchar(9) COLLATE Latin1_General_CS_AI',
      [],
    ],
    ['varbinary(4)', 'binary(6)', ['zeros-added']],
    ['binary(2)', 'binary(4)', ['zeros-added']],
    ['binary(2)', 'varbinary(4)', []],
    ['text', 'ntext', ['not-altered']],
    ['image', 'int', ['not-altered']],
    ['sql_variant', 'int', ['not-altered']],
    ['int IDENTITY', 'int IDENTITY NOT FOR REPLICATION', ['not-altered']],
    ['[bigint] IDENTITY', 'int IDENTITY', ['length-reduced']],
    ['int', 'date', ['not-altered']],
    ['nvarchar(10)', 'varbinary(10)', ['not-altered']],
    ['int', 'int IDENTITY', ['not-altered']],
    ['rowversion', 'binary(8)', ['not-altered']],
    ['int', 'AS 1 + 1', ['not-altered']],
    ['AS 1 + 1', 'AS 1 + 2', []],
  ])('%s to %s: %j', (from, to, codes) => {
    expect(typed(from, to).codes.filter((c) => c !== 'set-not-null')).toEqual(
      codes,
    );
  });

  test('a column left as it is has no statement', () => {
    expect(typed('int', 'date').text).not.toContain('ALTER COLUMN');
  });
});

test('a key on a column that changes goes and comes back with no warning', () => {
  const { text, warnings } = draft(
    'CREATE TABLE t (a int NOT NULL CONSTRAINT k PRIMARY KEY)',
    'CREATE TABLE t (a bigint NOT NULL CONSTRAINT k PRIMARY KEY)',
  );
  expect(warnings).toEqual([]);
  expect(text).toMatch(
    /DROP CONSTRAINT \[k\];\nALTER .* bigint NOT NULL;\nALTER .* ADD CONSTRAINT \[k\] PRIMARY KEY/,
  );
});

test('a DROP of a column with a default takes the default first, both comments', () => {
  const { text, commented } = draft(
    'CREATE TABLE t (a int, b int DEFAULT 1)',
    'CREATE TABLE t (a int)',
  );
  expect(commented).toBe(1);
  expect(text).toMatch(
    /^-- SET @sql = .*; EXEC \(@sql\);\n-- ALTER TABLE \[dbo\]\.\[t\] DROP COLUMN \[b\];$/m,
  );
});

test('what stays as it is when only NULL changes is said too', () => {
  const type = "varchar(20) MASKED WITH (FUNCTION = 'default()')";
  const { warnings } = typed2(`${type} NULL`, `${type} NOT NULL DEFAULT 'x'`);
  expect(warnings).toMatchObject([
    { code: 'not-altered', from: `${type} NULL`, to: `${type} NOT NULL` },
  ]);
});

test('a removed computed column that says identity does not count', () => {
  const { warnings, text } = draft(
    `CREATE TABLE t (a int, c AS 'identity')`,
    'CREATE TABLE t (a int, b int IDENTITY)',
  );
  expect(warnings.map(({ code }) => code)).toEqual(['drop-column']);
  expect(text).toContain('IDENTITY');
});

test('a second IDENTITY is not added while a removed column counts', () => {
  const { text, warnings } = draft(
    'CREATE TABLE t (a int IDENTITY, x int)',
    'CREATE TABLE t (b int IDENTITY, x int)',
  );
  expect(warnings.map(({ code }) => code)).toContain('not-altered');
  expect(text).toContain('ADD [b] int NULL;');
});

test.each(['mysql', 'postgresql'] as const)(
  '%s: a type that only says identity takes NULL as before',
  (dialect) => {
    const type = dialect === 'mysql' ? "enum('identity','card')" : 'identity';
    const of = (rest: string) =>
      importDdl(
        `CREATE TABLE t (id int PRIMARY KEY, kind ${type}${rest});`,
        dialect,
      ).model as ReadonlyModel;
    const { text, warnings } = ddlAlter(of(''), of(" DEFAULT 'card'"), dialect);
    expect(text).toContain('card');
    expect(text).not.toContain('NOT NULL');
    expect(warnings).toEqual([]);
  },
);

test('a type of one’s own that says NULL itself says it once', () => {
  const model = read('CREATE TABLE t (a int)');
  const result = createEditor(model).execute({
    type: 'attribute.update',
    entity: 't',
    id: 'a',
    set: { physical: { types: { sqlserver: 'bigint NULL' } } },
  });
  if (!result.ok) throw new Error(result.message);
  expect(ddlAlter(model, result.model, 'sqlserver').text).toContain(
    'ALTER COLUMN [a] bigint NULL;',
  );
});

test('a column that stays for a foreign key’s sake has a partial limit of its own', () => {
  const { warnings } = draft(
    `CREATE TABLE p (id smallint CONSTRAINT p_pk PRIMARY KEY); CREATE TABLE c (p_id smallint MASKED WITH (FUNCTION = 'default()') CONSTRAINT c_fk REFERENCES p (id));`,
    `CREATE TABLE p (id int IDENTITY CONSTRAINT p_pk PRIMARY KEY); CREATE TABLE c (p_id int CONSTRAINT c_fk REFERENCES p (id));`,
  );
  expect(warnings.map(({ code }) => code)).toEqual([
    'not-altered',
    'not-altered',
  ]);
});
