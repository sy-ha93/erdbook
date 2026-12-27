import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { ddlDialects } from '../ddl/dialects/index.js';
import { exportDdl } from '../ddl/export.js';
import { ddlMergeCommand } from '../ddl-merge/command.js';
import { planDdlMerge } from '../ddl-merge/plan.js';
import { createEditor } from '../command/editor.js';
import { ddlModel, table, typed, primaryKey } from '../testing/ddl/models.js';
import { changeAtRandom } from '../testing/random-changes.js';
import {
  syntheticDdl,
  syntheticSchema,
} from '../testing/ddl-import/synthetic.js';
import type { ReadonlyModel } from '../model/types.js';
import { importDdl } from './import.js';

const GOLDEN = readFileSync(
  new URL('../ddl/golden/shop.sqlite.sql', import.meta.url),
  'utf8',
);

const read = (text: string) => {
  const result = importDdl(text, 'sqlite', { subjectAreas: false });
  return {
    ...result,
    codes: result.issues.map(({ code }) => code),
    messages: result.issues.map(({ message }) => message),
  };
};
const again = (model: ReadonlyModel | undefined) =>
  exportDdl(model!, ddlDialects.sqlite).text;

/** What SQLite made of `text`. */
function catalog(text: string) {
  const db = new DatabaseSync(':memory:');
  db.exec(text);
  const all = (sql: string, ...given: string[]) =>
    db.prepare(sql).all(...given);
  return all(
    `SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY name`,
  ).map(({ name }) => ({
    name,
    columns: all(
      'SELECT name, lower(type) type, "notnull", dflt_value, pk FROM pragma_table_xinfo(?)',
      name as string,
    ),
    foreignKeys: all(
      'SELECT seq, "table", "from", "to", on_update, on_delete FROM pragma_foreign_key_list(?) ORDER BY "table", "from", seq',
      name as string,
    ),
    indexes: all(
      `SELECT l."unique", l.origin = 'pk' AS pk, (SELECT group_concat(name) FROM pragma_index_info(l.name)) AS columns FROM pragma_index_list(?) l ORDER BY 1, 2, 3`,
      name as string,
    ),
  }));
}

test('the golden file comes back to the byte', () => {
  const { model, issues, counts } = read(GOLDEN);
  expect(issues).toEqual([]);
  expect(counts.entities).toBe(10);
  expect(
    exportDdl(
      importDdl(GOLDEN, 'sqlite', { modelId: 'shop' }).model!,
      ddlDialects.sqlite,
    ).text,
  ).toBe(GOLDEN);
  expect(
    model!.entities.find(({ data }) => data.id === 'orders')!.data,
  ).toMatchObject({ name: '주문', nameSource: 'comment' });
});

test.each([1, 6, 11, 16, 21])(
  'changed models make the same schema again, from seed %i',
  (from) => {
    let ran = 0;
    for (let seed = from; seed < from + 5; seed += 1) {
      const first = importDdl(
        syntheticDdl(syntheticSchema(seed, 14), 'postgresql'),
        'postgresql',
        { subjectAreas: false },
      ).model!;
      const editor = createEditor(first);
      changeAtRandom(editor, seed, 40, true);
      const text = again(editor.model);
      if (text === '') continue;
      ran += 1;
      const { model, counts } = read(text);
      expect(counts.statements.unparsed).toBe(0);
      const next = again(model).split('\n').slice(3).join('\n');
      expect(catalog(next)).toEqual(catalog(text));
    }
    expect(ran).toBeGreaterThan(1);
  },
);

test('a script as people write one', () => {
  const text = `
PRAGMA foreign_keys=OFF;
.mode list
BEGIN TRANSACTION;
CREATE TABLE sqlite_sequence(name,seq);
CREATE TABLE IF NOT EXISTS "users" ( -- 사용자
  id INTEGER PRIMARY KEY AUTOINCREMENT, -- 번호
  -- the next one is a name
  [login name] VARCHAR(50) NOT NULL UNIQUE ON CONFLICT IGNORE,
  \`key\` TEXT COLLATE NOCASE DEFAULT "none", /* 열쇠 */
  active BOOLEAN DEFAULT TRUE,
  score DOUBLE DEFAULT -1.5,
  state TEXT DEFAULT fresh,
  raw BLOB DEFAULT x'00ff',
  made TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  full_name TEXT GENERATED ALWAYS AS ("login name" || ';') STORED,
  short AS (substr(state, 1, 3))
);
INSERT INTO users(id) VALUES (1);
CREATE TABLE main.posts (
  "id" INTEGER,
  author INT REFERENCES users ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  parent INTEGER,
  owner INTEGER REFERENCES users ON DELETE SET DEFAULT NOT NULL,
  anything,
  CHECK (parent <> 'a,b'),
  PRIMARY KEY ("id" AUTOINCREMENT)
  CONSTRAINT up FOREIGN KEY (parent) REFERENCES 'posts' ('id') ON UPDATE SET NULL
  UNIQUE (author, parent)
) STRICT, WITHOUT ROWID;
CREATE UNIQUE INDEX IF NOT EXISTS main.ix_a ON posts (author COLLATE NOCASE);
CREATE INDEX ix_b ON posts ( -- 찾기
  parent DESC
);
CREATE INDEX ix_c ON posts (lower(anything));
CREATE TRIGGER t AFTER INSERT ON users BEGIN
  UPDATE users SET state = CASE WHEN 1 THEN 'a' END;
  CREATE_TABLE;
END;
CREATE VIEW v AS SELECT 1;
CREATE VIRTUAL TABLE f USING fts5(a, b);
CREATE TEMP TABLE x (a);
ALTER TABLE users ADD COLUMN 'late' text;
COMMIT;
/* open`;
  const { model, messages, counts } = read(text);
  expect(counts.statements).toEqual({
    imported: 6,
    ignored: 6,
    unsupported: 4,
    unparsed: 0,
  });
  const of = (id: string) =>
    model!.entities.find(({ data }) => data.id === id)!.data;
  expect(of('users').name).toBe('사용자');
  expect(
    of('users').attributes.map(
      ({ name, physical, type, default: value, nullable }) => [
        physical!.name,
        name,
        type?.base,
        physical!.types?.sqlite,
        value,
        nullable,
      ],
    ),
  ).toEqual([
    ['id', '번호', 'integer', 'INTEGER AUTOINCREMENT', undefined, false],
    ['login name', 'login name', 'string', undefined, undefined, false],
    ['key', '열쇠', 'string', 'TEXT COLLATE NOCASE', 'none', undefined],
    ['active', 'active', 'boolean', undefined, true, undefined],
    ['score', 'score', 'float', 'DOUBLE', -1.5, undefined],
    ['state', 'state', 'string', undefined, 'fresh', undefined],
    ['raw', 'raw', 'binary', undefined, { expression: "x'00ff'" }, undefined],
    [
      'made',
      'made',
      'datetime',
      'TIMESTAMP',
      { expression: 'CURRENT_TIMESTAMP' },
      undefined,
    ],
    [
      'full_name',
      'full_name',
      'string',
      `TEXT GENERATED ALWAYS AS ("login name" || ';') STORED`,
      undefined,
      undefined,
    ],
    [
      'short',
      'short',
      undefined,
      'AS (substr(state, 1, 3))',
      undefined,
      undefined,
    ],
    ['late', 'late', 'string', undefined, undefined, undefined],
  ]);
  expect(of('posts').attributes[0]!.physical!.types).toEqual({
    sqlite: 'INTEGER AUTOINCREMENT',
  });
  expect(of('posts').keys).toMatchObject([
    { kind: 'primary', attributes: ['id'] },
    { kind: 'alternate', attributes: ['author', 'parent'] },
    { kind: 'alternate', physical: { name: 'ix_a' } },
    { kind: 'inversion', physical: { name: 'ix_b', comment: '찾기' } },
  ]);
  expect(model!.relationships).toHaveLength(3);
  expect(messages.join('\n')).toMatchInlineSnapshot(`
    "column "users"."login name": ON CONFLICT IGNORE is not imported
    column "posts"."author" has the type "int", but the referenced column "users"."id" gives "integer"; the column keeps its type until the relationship is edited
    a foreign key of table "posts": DEFERRABLE is not imported
    a foreign key of table "posts": INITIALLY DEFERRED is not imported
    column "posts"."anything": it has no type; imported as blob, which keeps every value as it is too
    table "posts": a CHECK constraint is not imported
    table "posts": STRICT is not imported
    table "posts": WITHOUT ROWID is not imported
    key "ix_a" of table "posts": COLLATE is not imported
    key "ix_b" of table "posts": DESC is not imported
    key "ix_c" of table "posts": not imported: it has an expression
    CREATE TRIGGER is not imported
    CREATE VIEW is not imported
    CREATE VIRTUAL TABLE is not imported
    CREATE TEMPORARY TABLE is not imported"
  `);
  const db = new DatabaseSync(':memory:');
  db.exec(again(model));
});

test('comments of several lines come back; those of no column, and tags, are left', () => {
  const model = ddlModel({
    entities: [
      table(
        't',
        [
          typed(
            'a',
            { base: 'integer' },
            {
              nullable: false,
              physical: { name: 'a', comment: 'one\n\n  two\nthree' },
            },
          ),
          typed('b', { base: 'string' }, { name: '이름' }),
        ],
        {
          keys: primaryKey('a'),
          physical: { name: 't', comment: 'x\ny' },
        },
      ),
    ],
  });
  const text = again(model);
  const back = read(text);
  expect(back.issues).toEqual([]);
  expect(back.model!.entities[0]!.data).toMatchObject({
    physical: { comment: 'x\ny' },
    attributes: [
      { physical: { comment: 'one\n\n  two\nthree' } },
      { name: '이름' },
    ],
  });
  const other = read(
    `-- file\nCREATE TABLE t ( -- 표\n  -- first part\n  a int, -- 에이\n  -- second part\n  b int -- 비\n  , c /* no */ int\n); -- after\n-- more\nCREATE TABLE u (a int);`,
  );
  expect(
    other.model!.entities.flatMap(({ data }) => [
      data.name,
      ...data.attributes.map(({ name }) => name),
    ]),
  ).toEqual(['표', '에이', '비', 'c', 'u', 'a']);
});

test('the database is put into the model it was exported from', () => {
  const model = importDdl(GOLDEN, 'sqlite').model!;
  expect(planDdlMerge(model, read(GOLDEN).model!, 'sqlite').items).toEqual([]);
  const next = read(
    GOLDEN.replace('"EMAIL" varchar(320)', '"EMAIL" text, "NEW" int'),
  ).model!;
  const { items } = planDdlMerge(model, next, 'sqlite');
  expect(items).toHaveLength(2);
  const editor = createEditor(model);
  const done = editor.execute(
    ddlMergeCommand(model, next, 'sqlite', {
      chosen: items.map(({ id }) => id),
    })!,
  );
  expect(done.ok).toBe(true);
  expect(planDdlMerge(editor.model, next, 'sqlite').items).toEqual([]);
});

test('a text default of a column of bytes stays a text', () => {
  const text = `CREATE TABLE t (a blob DEFAULT 'x', b DEFAULT "y");`;
  const { model } = read(text);
  const of = (sql: string) => {
    const db = new DatabaseSync(':memory:');
    db.exec(sql);
    db.exec('INSERT INTO t DEFAULT VALUES');
    return db.prepare('SELECT * FROM t').get();
  };
  expect(of(again(model))).toEqual(of(text));
});

test('what the review found', () => {
  // CRLF, and a bare line of dashes below a comment.
  const crlf = read(
    `CREATE TABLE t (\r\n  a int, -- 에이\r\n  --\r\n  -- part\r\n  b int /* 비\r\n둘 */\r\n);`,
  );
  expect(crlf.model!.entities[0]!.data.attributes).toMatchObject([
    { name: '에이' },
    { name: 'b', physical: { comment: '비\r\n둘' } },
  ]);
  expect(
    read(GOLDEN.replaceAll('\n', '\r\n')).model!.entities.map(
      ({ data }) => data.name,
    ),
  ).toEqual(read(GOLDEN).model!.entities.map(({ data }) => data.name));
  // Rails' tag.
  const [tagged] = read(
    `CREATE TABLE u (id integer, "email" varchar /*application='Blog',action='x'*/)`,
  ).model!.entities;
  expect(tagged!.data.attributes[1]!.name).toBe('email');
  // Types and defaults that keep a text.
  const text = `CREATE TABLE p (id integer PRIMARY KEY);
CREATE TABLE t (a long varchar DEFAULT '007', b text DEFAULT '007' REFERENCES p(id) ON INSERT CASCADE, c real DEFAULT 5., d blob DEFAULT x'6162', e bigint REFERENCES p);`;
  const { model } = read(text);
  const row = (sql: string) => {
    const db = new DatabaseSync(':memory:');
    db.exec(`PRAGMA foreign_keys = OFF; ${sql}`);
    db.exec('INSERT INTO t DEFAULT VALUES');
    return db.prepare('SELECT * FROM t').get();
  };
  const back = exportDdl(model!, ddlDialects.sqlite);
  expect(row(back.text)).toEqual(row(text));
  expect(model!.entities[1]!.data.attributes[3]!.default).toBe('ab');
  // `bigint` and `integer` hold the same values; a text is another matter.
  expect(
    back.issues.filter(({ code }) => code === 'foreign-key-type'),
  ).toHaveLength(1);
});
