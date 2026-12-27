import { DatabaseSync } from 'node:sqlite';
import { expect, test } from 'vitest';
import { createEditor } from '../command/editor.js';
import { importDdl } from '../ddl-import/import.js';
import type { ReadonlyModel } from '../model/types.js';
import { alterText, ddlOf, versions } from '../testing/ddl-alter/cases.js';
import { cachedExampleFiles, loadFiles } from '../testing/editing.js';
import { ddlAlter } from './alter.js';

/** `docs/specs/ddl-sqlite-alter.md`. SQLite comes with Node, so the drafts run here. */

const read = (text: string): ReadonlyModel => {
  const { model, issues } = importDdl(text, 'sqlite', { subjectAreas: false });
  if (!model) throw new Error(JSON.stringify(issues));
  return model;
};
const all = (db: DatabaseSync, sql: string) =>
  db
    .prepare(sql)
    .all()
    .map((row) => ({ ...row }));
const open = (...texts: string[]) => {
  const db = new DatabaseSync(':memory:');
  for (const text of texts) db.exec(text);
  return db;
};

/** Tables, columns, keys, foreign keys and indexes; the order of the columns is not compared. */
const catalog = (db: DatabaseSync) =>
  all(
    db,
    "SELECT name, sql FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
  ).map(({ name, sql }) => {
    const of = (query: string) =>
      db
        .prepare(query)
        .all(name as string)
        .map((row) => JSON.stringify(Object.values(row)))
        .sort();
    return {
      name,
      counts: /AUTOINCREMENT/.test(sql as string),
      columns: of(
        'SELECT name, type, "notnull", dflt_value, pk, hidden FROM pragma_table_xinfo(?)',
      ),
      links: of(
        `SELECT "table", group_concat("from"), group_concat("to"), on_update, on_delete FROM pragma_foreign_key_list(?) GROUP BY id`,
      ),
      keys: of(
        `SELECT CASE origin WHEN 'c' THEN name END, "unique", origin, (SELECT group_concat(name) FROM pragma_index_info(l.name)) FROM pragma_index_list(?) l`,
      ),
    };
  });

function becomes(before: ReadonlyModel, after: ReadonlyModel): void {
  const text = alterText(before, after, 'sqlite');
  const db = open(ddlOf(before, 'sqlite'), text);
  expect(catalog(db), text).toEqual(catalog(open(ddlOf(after, 'sqlite'))));
  expect(all(db, 'PRAGMA integrity_check')).toEqual([
    { integrity_check: 'ok' },
  ]);
  db.close();
}

test('the same model has nothing to change', async () => {
  const model = await loadFiles(cachedExampleFiles());
  expect(ddlAlter(model, model, 'sqlite')).toMatchObject({
    statements: 0,
    commented: 0,
    warnings: [],
  });
});

test.each([1, 4, 7, 10])(
  'a database altered is that of the later version, both ways, from seed %i',
  (from) => {
    for (let seed = from; seed < from + 3; seed += 1) {
      const { before, after } = versions('sqlite', seed);
      becomes(before, after);
      becomes(after, before);
    }
  },
);

const PARENT = `CREATE TABLE p (id integer PRIMARY KEY AUTOINCREMENT, n varchar(9));`;
const CHILD = `CREATE TABLE c (id integer PRIMARY KEY, p_id int CONSTRAINT f REFERENCES p(id) ON DELETE CASCADE, v text DEFAULT 'x', gone int NOT NULL);
CREATE INDEX c_v ON c (v);`;
const ROWS = `INSERT INTO p VALUES (1, NULL), (2, 'b'), (9, 'c'); DELETE FROM p WHERE id = 9;
INSERT INTO c VALUES (1, 1, '007', 5), (2, 2, NULL, 6);`;

test('a new column, with a foreign key and a comment, and an index need no new table', () => {
  const before = read(PARENT + CHILD);
  const after = read(
    `${PARENT}CREATE TABLE c (id integer PRIMARY KEY, p_id int CONSTRAINT f REFERENCES p(id) ON DELETE CASCADE, v text DEFAULT 'x', gone int NOT NULL,
      q int CONSTRAINT g REFERENCES p(id) ON DELETE SET NULL, -- 큐
      w text NOT NULL DEFAULT 'it''s');
CREATE INDEX c_w ON c (w);`,
  );
  const { text, warnings } = ddlAlter(before, after, 'sqlite');
  expect(warnings).toEqual([]);
  expect(text.slice(text.indexOf('\n\n') + 2))
    .toBe(`-- All of it or nothing: run it outside of a transaction of your own.
PRAGMA foreign_keys = OFF;
PRAGMA legacy_alter_table = OFF;
BEGIN;
DROP INDEX "c_v";
ALTER TABLE "c" ADD COLUMN "q" int CONSTRAINT "g" REFERENCES "p" ("id") ON DELETE SET NULL /* 큐 */;
ALTER TABLE "c" ADD COLUMN "w" text NOT NULL DEFAULT 'it''s';
CREATE INDEX "c_w" ON "c" ("w");
COMMIT;
PRAGMA foreign_keys = ON;
`);
  becomes(before, after);
});

test('a table made anew keeps every row, the column that goes and where the numbers go on', () => {
  const before = read(PARENT + CHILD);
  const after = read(
    `CREATE TABLE p (id integer PRIMARY KEY AUTOINCREMENT, n text DEFAULT 'none');
CREATE TABLE c (id integer PRIMARY KEY, p_id int CONSTRAINT f REFERENCES p(id) ON DELETE CASCADE, v int, k text NOT NULL DEFAULT (lower('K')));
CREATE INDEX c_v ON c (v);`,
  );
  const { text, warnings } = ddlAlter(before, after, 'sqlite');
  expect(warnings.map(({ code }) => code)).toEqual([
    'table-remade',
    'table-remade',
    'values-cut',
    'drop-column',
    'kept-not-null',
  ]);
  const db = open(
    ddlOf(before, 'sqlite'),
    ROWS,
    // A view and a child's foreign key name the table that is made anew.
    'CREATE VIEW seen AS SELECT n FROM p; PRAGMA foreign_keys = ON;',
    text,
  );
  expect(all(db, 'SELECT * FROM c')).toEqual([
    { id: 1, p_id: 1, v: 7, k: 'k', gone: 5 },
    { id: 2, p_id: 2, v: null, k: 'k', gone: 6 },
  ]);
  db.exec("INSERT INTO p (n) VALUES ('d')");
  expect(all(db, 'SELECT * FROM p')).toEqual([
    { id: 1, n: null },
    { id: 2, n: 'b' },
    { id: 10, n: 'd' },
  ]);
  expect(all(db, 'SELECT count(*) AS n FROM seen')).toEqual([{ n: 3 }]);
  db.exec('DELETE FROM p WHERE id = 1');
  expect(all(db, 'SELECT id FROM c')).toEqual([{ id: 2 }]);
  expect(
    all(db, "SELECT name FROM sqlite_schema WHERE name LIKE 'erdbook%'"),
  ).toEqual([]);
});

test.each([
  ['a row without a value', `n varchar(9) NOT NULL`, ''],
  ['two rows of one value', `n varchar(9) UNIQUE`, `UPDATE p SET n = 'b';`],
  ['a row without a parent', `n varchar(9) CONSTRAINT x REFERENCES q (id)`, ''],
  ['a default sqlite refuses', `n varchar(9) DEFAULT (sysdate)`, ''],
])(
  '%s: a program that goes on after the error loses nothing',
  (_, column, more) => {
    const q = 'CREATE TABLE q (id varchar(9) PRIMARY KEY);';
    const before = read(PARENT + CHILD + q);
    const after = read(
      `CREATE TABLE p (id integer PRIMARY KEY AUTOINCREMENT, ${column});${q}
CREATE TABLE c (id integer PRIMARY KEY, p_id int CONSTRAINT f REFERENCES p(id) ON DELETE CASCADE, v int, gone int NOT NULL);`,
    );
    const { text } = ddlAlter(before, after, 'sqlite');
    const db = open(ddlOf(before, 'sqlite'), ROWS + more);
    const state = () => [
      all(
        db,
        "SELECT name, sql FROM sqlite_schema WHERE name <> 'sqlite_sequence' ORDER BY name",
      ),
      all(db, 'SELECT * FROM p'),
      all(db, 'SELECT * FROM c'),
    ];
    const was = state();
    let failed = 0;
    for (const one of text.split(/;\n/)) {
      try {
        db.exec(one);
      } catch {
        failed += 1;
      }
    }
    expect(failed).toBeGreaterThan(0);
    expect(state()).toEqual(was);
  },
);

test('names change where others have them, in case only, and in a schema', () => {
  becomes(
    read(
      `CREATE TABLE a (x int, y int); CREATE TABLE b (x int); CREATE INDEX i ON a (x); CREATE INDEX j ON b (x);`,
    ),
    read(
      `CREATE TABLE B (x int, y int); CREATE TABLE i (x int); CREATE INDEX b_old ON B (x); CREATE INDEX a ON i (x);`,
    ),
  );
});

test('a new name in a schema is a new name here', () => {
  const { model } = importDdl(
    'CREATE SCHEMA s; CREATE TABLE s.t (a integer);',
    'postgresql',
  );
  const editor = createEditor(model as ReadonlyModel);
  editor.execute({
    type: 'entity.update',
    id: 't',
    set: { physical: { name: 'u', schema: 's' } },
  });
  const { text, commented } = ddlAlter(model!, editor.model, 'sqlite');
  expect(text).toContain('ALTER TABLE "t" RENAME TO "u";');
  expect(commented).toBe(0);
});

test('only comments and names of constraints: nothing runs, and it is told', () => {
  const { statements, warnings } = ddlAlter(
    read('CREATE TABLE t (a int, CONSTRAINT k UNIQUE (a));'),
    read('CREATE TABLE t (a int, -- 에이\n CONSTRAINT l UNIQUE (a));'),
    'sqlite',
  );
  expect(statements).toBe(0);
  expect(warnings.map(({ code }) => code)).toEqual(['text-only']);
});
