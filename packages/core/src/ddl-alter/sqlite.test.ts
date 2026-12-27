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

test.each([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])(
  'a database altered is that of the later version, both ways, seed %i',
  (seed) => {
    const { before, after } = versions('sqlite', seed);
    becomes(before, after);
    becomes(after, before);
  },
);

const rename = (entity: string, id: string, name: string) => ({
  type: 'attribute.update',
  entity,
  id,
  set: { physical: { name } },
});
const retype = (entity: string, id: string, type: string) => ({
  type: 'attribute.update',
  entity,
  id,
  set: { physical: { types: { sqlite: type } } },
});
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
  const { text, warnings, statements } = ddlAlter(before, after, 'sqlite');
  expect(warnings).toEqual([]);
  expect(statements).toBe(4);
  expect(text).toContain(`
DROP INDEX "c_v";
ALTER TABLE "c" ADD COLUMN "q" int CONSTRAINT "g" REFERENCES "p" ("id") ON DELETE SET NULL /* 큐 */;
ALTER TABLE "c" ADD COLUMN "w" text NOT NULL DEFAULT 'it''s';
CREATE INDEX "c_w" ON "c" ("w");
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

/** Every statement by itself, going on after an error as `sqlite3` does with a file. */
const goingOn = (db: DatabaseSync, text: string): string[] => {
  const errors: string[] = [];
  for (const one of text.split(/;\n/)) {
    try {
      db.exec(one);
    } catch (error) {
      errors.push((error as Error).message);
    }
  }
  return errors;
};
const state = (db: DatabaseSync) =>
  all(
    db,
    "SELECT name, sql FROM sqlite_schema WHERE type <> 'view' ORDER BY name",
  ).map((one) => [
    one,
    one.sql !== null && /^CREATE TABLE/.test(one.sql as string)
      ? all(db, `SELECT * FROM "${one.name as string}"`)
      : [],
  ]);

const T = 'CREATE TABLE t (id integer PRIMARY KEY, a text, n varchar(9));';
const T_ROWS = `INSERT INTO t VALUES (1, 'secret', '1'), (2, 'other', '2');`;
const Q = 'CREATE TABLE q (id varchar(9) PRIMARY KEY);';
const P = (column: string) =>
  `CREATE TABLE p (id integer PRIMARY KEY AUTOINCREMENT, ${column});${Q}
CREATE TABLE c (id integer PRIMARY KEY, p_id int CONSTRAINT f REFERENCES p(id) ON DELETE CASCADE, v int);`;

test.each<[string, string, string, string, unknown[]?]>([
  [
    'a row without a value',
    PARENT + CHILD + Q,
    P('n varchar(9) NOT NULL'),
    ROWS,
  ],
  [
    'two rows of one value',
    PARENT + CHILD + Q,
    P('n varchar(9) UNIQUE'),
    `${ROWS} UPDATE p SET n = 'b';`,
  ],
  [
    'a row without a parent',
    PARENT + CHILD + Q,
    P('n varchar(9) CONSTRAINT x REFERENCES q (id)'),
    ROWS,
  ],
  [
    'a default sqlite refuses',
    PARENT + CHILD + Q,
    P('n varchar(9) DEFAULT (sysdate)'),
    ROWS,
  ],
  [
    'a name that cannot change for a broken view',
    T,
    'CREATE TABLE t (id integer PRIMARY KEY, b text, n int);',
    `${T_ROWS} CREATE TABLE x (y); CREATE VIEW v AS SELECT y FROM x; DROP TABLE x;`,
    [rename('t', 'a', 'b'), retype('t', 'n', 'int')],
  ],
  [
    'two names that cannot change places',
    T,
    '',
    `${T_ROWS} CREATE TABLE x (y); CREATE VIEW v AS SELECT y FROM x; DROP TABLE x;`,
    [rename('t', 'a', 'x'), rename('t', 'n', 'a'), rename('t', 'a', 'n')],
  ],
  [
    'a column the model does not know',
    T,
    'CREATE TABLE t (id integer PRIMARY KEY, a text, n int);',
    `${T_ROWS} ALTER TABLE t ADD COLUMN extra text; UPDATE t SET extra = 'x';`,
  ],
  [
    'a table the model does not know has the name, and a DROP that is run',
    'CREATE TABLE y (id int, n varchar(9), secret text); CREATE TABLE x (id int, n varchar(9), note text);',
    '',
    `INSERT INTO y VALUES (1, 'y', 's'); INSERT INTO x VALUES (1, NULL, 'x'); CREATE TABLE z (a);`,
    [
      { type: 'entity.update', id: 'y', set: { physical: { name: 'z' } } },
      { type: 'entity.update', id: 'x', set: { physical: { name: 'y' } } },
      retype('x', 'n', 'int'),
      { type: 'attribute.delete', entity: 'x', id: 'note' },
    ],
  ],
  [
    'a table has a name of the draft',
    T,
    'CREATE TABLE t (id integer PRIMARY KEY, a text, n int);',
    `${T_ROWS} CREATE TABLE erdbook_old_1 (a); INSERT INTO erdbook_old_1 VALUES (1);`,
  ],
])(
  '%s: a program that goes on after the error loses nothing',
  (_, from, to, rows, commands) => {
    const before = read(from);
    let after: ReadonlyModel;
    if (commands === undefined) after = read(to);
    else {
      const result = createEditor(before).execute({
        type: 'batch',
        commands: commands as never,
      });
      if (!result.ok) throw new Error(result.message);
      after = result.model;
    }
    for (const enableDoubleQuotedStringLiterals of [false, true]) {
      const db = new DatabaseSync(':memory:', {
        enableDoubleQuotedStringLiterals,
      });
      db.exec(ddlOf(before, 'sqlite') + rows);
      const was = state(db);
      const errors = goingOn(db, alterText(before, after, 'sqlite'));
      expect(errors).toContain('cannot commit - no transaction is active');
      expect(state(db)).toEqual(was);
      db.close();
    }
  },
);

test('a removed table gives its name: the foreign key goes to the other, and one that stays without its key is told', () => {
  const before = read(
    `CREATE TABLE a (id integer PRIMARY KEY); CREATE TABLE b (id integer PRIMARY KEY, code text UNIQUE); CREATE TABLE c (a_id int REFERENCES a (id)); CREATE TABLE d (code text REFERENCES b (code));`,
  );
  const mid = read(
    `CREATE TABLE b (id integer PRIMARY KEY, code text); CREATE TABLE c (a_id int REFERENCES b (id));`,
  );
  const result = createEditor(mid).execute({
    type: 'entity.update',
    id: 'b',
    set: { physical: { name: 'a' } },
  });
  if (!result.ok) throw new Error(result.message);
  const { text, warnings } = ddlAlter(before, result.model, 'sqlite');
  expect(warnings.map(({ code }) => code)).toContain('parent-key-gone');
  const db = open(ddlOf(before, 'sqlite'), text);
  expect(all(db, `SELECT "table" FROM pragma_foreign_key_list('c')`)).toEqual([
    { table: 'a' },
  ]);
  becomes(before, result.model);
});

test('new computed columns read new ones, and what is lost or fails is told', () => {
  becomes(
    read('CREATE TABLE t (id int);'),
    read('CREATE TABLE t (id int, d int AS (y + 1), y int);'),
  );
  becomes(
    read('CREATE TABLE t (id int);'),
    read('CREATE TABLE t (id int, d int AS (e + 1), e int AS (id + 1));'),
  );
  const codes = (from: string, to: string) =>
    ddlAlter(read(from), read(to), 'sqlite').warnings.map(({ code }) => code);
  expect(
    codes(
      'CREATE TABLE t (a int, b int);',
      'CREATE TABLE t (a int, b int AS (a + 1));',
    ),
  ).toEqual(['table-remade', 'now-computed']);
  expect(
    codes(
      'CREATE TABLE t (a text PRIMARY KEY);',
      'CREATE TABLE t (a integer PRIMARY KEY);',
    ),
  ).toContain('type-changed');
});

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
