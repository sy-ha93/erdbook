import { describe, expect, test } from 'vitest';
import { createEditor } from '../command/editor.js';
import { exportDbml } from '../dbml/export.js';
import { importDbml } from '../dbml/import.js';
import { ddlAlter } from '../ddl-alter/alter.js';
import { importDdl } from '../ddl-import/import.js';
import type { ReadonlyModel } from '../model/types.js';
import {
  commentedModel,
  ddlModel,
  table,
  typed,
} from '../testing/ddl/models.js';
import { validateModel } from '../validate/index.js';
import { ddlDialects } from './dialects/index.js';
import { exportDdl } from './export.js';

/** `docs/specs/physical-comment.md`. */

const both = ['postgresql', 'mysql'] as const;
const textOf = (model: ReadonlyModel, dialect: keyof typeof ddlDialects) => {
  const { text, issues } = exportDdl(model, ddlDialects[dialect]);
  expect(issues.filter(({ severity }) => severity === 'error')).toEqual([]);
  return text;
};
const read = (text: string, dialect: (typeof both)[number]) => {
  const { model, issues } = importDdl(text, dialect, {
    modelId: 'm',
    subjectAreas: false,
  });
  return { data: model!.entities[0]!.data, model: model!, issues };
};
const keyComments = ({ keys }: ReturnType<typeof read>['data']) =>
  (keys ?? []).map(({ id, physical }) => [id, physical?.comment]);

describe('DB 주석', () => {
  test('the model is valid', () => {
    expect(validateModel(commentedModel())).toEqual([]);
  });

  test('postgresql: the comment itself, and the logical name where there is none', () => {
    const text = textOf(commentedModel(), 'postgresql');
    expect(text.match(/^COMMENT ON [^;]*;/gm)).toEqual([
      `COMMENT ON TABLE "commented" IS 'table''s\ncomment';`,
      `COMMENT ON COLUMN "commented"."a" IS 'column comment';`,
      `COMMENT ON COLUMN "commented"."b" IS 'B 열';`,
      `COMMENT ON INDEX "c_pk" IS '기본 키';`,
      `COMMENT ON INDEX "c_uq" IS 'unique';`,
      `COMMENT ON INDEX "c_ix" IS 'it''s an index';`,
    ]);
  });

  test('mysql: after the columns of a key', () => {
    const text = textOf(commentedModel(), 'mysql');
    expect(text).toContain("PRIMARY KEY (`a`) COMMENT '기본 키'");
    expect(text).toContain("UNIQUE (`b`) COMMENT 'unique'");
    expect(text).toContain("(`a`, `b`) COMMENT 'it''s an index'");
  });

  test('a comment equal to the name is written: someone wrote it', () => {
    const model = ddlModel({
      entities: [
        table('t', [typed('c', { base: 'integer' })], {
          physical: { name: 't', comment: 't' },
        }),
      ],
    });
    expect(textOf(model, 'postgresql')).toContain(
      `COMMENT ON TABLE "t" IS 't'`,
    );
  });

  test('one over the limit is told at the comment', () => {
    const model = structuredClone(commentedModel()) as ReturnType<
      typeof commentedModel
    >;
    const data = structuredClone(model.entities[0]!.data);
    data.physical!.comment = 'x'.repeat(2049);
    data.attributes[0]!.physical!.comment = 'x'.repeat(1025);
    data.keys![2]!.physical!.comment = 'x'.repeat(1025);
    const { issues } = exportDdl(
      { ...model, entities: [{ ...model.entities[0]!, data }] },
      ddlDialects.mysql,
    );
    expect(issues.map(({ code, path }) => [code, path])).toEqual([
      ['comment-too-long', '/attributes/0/physical/comment'],
      ['comment-too-long', '/keys/2/physical/comment'],
      ['comment-too-long', '/physical/comment'],
    ]);
  });

  test.each(both)('%s: what is written is read back', (dialect) => {
    const text = textOf(commentedModel(), dialect);
    const { data, model, issues } = read(text, dialect);
    expect(issues).toEqual([]);
    expect(keyComments(data).map(([, comment]) => comment)).toEqual([
      '기본 키',
      'unique',
      "it's an index",
    ]);
    // Two lines describe; one short line is a name, as it always was.
    expect(data).toMatchObject({
      name: 'commented',
      physical: { comment: "table's\ncomment" },
    });
    expect(data.attributes.map(({ name }) => name)).toEqual([
      'column comment',
      'B 열',
    ]);
    expect(textOf(model, dialect)).toBe(text);
  });

  test('a comment of over 60 characters is no name', () => {
    const at = (n: number) => {
      const { data } = read(
        `CREATE TABLE t (a int COMMENT '${'가'.repeat(n)}')`,
        'mysql',
      );
      const { name, nameSource, physical } = data.attributes[0]!;
      return [name.length, nameSource, physical?.comment?.length];
    };
    expect(at(60)).toEqual([60, 'comment', undefined]);
    expect(at(61)).toEqual([1, 'inferred', 61]);
  });

  test('postgresql: an index is found by schema, search path and the made name of a primary key', () => {
    const { model, issues } = importDdl(
      `CREATE TABLE s.t (a int PRIMARY KEY, b int);
       CREATE TABLE u (a int PRIMARY KEY);
       CREATE INDEX "Ix" ON s.t (b);
       COMMENT ON INDEX s.t_pkey IS 'first';
       COMMENT ON INDEX s.t_pkey IS 'pk of t';
       COMMENT ON INDEX u_pkey IS 'pk of u';
       COMMENT ON INDEX s.ix IS 'no such name';
       COMMENT ON INDEX t_pkey IS 'not on the path';
       SET search_path = s;
       COMMENT ON INDEX "Ix" IS 'ix';`,
      'postgresql',
      { subjectAreas: false },
    );
    expect(
      model!.entities.map(({ data }) =>
        data.keys!.map(({ physical }) => physical?.comment),
      ),
    ).toEqual([['pk of t', 'ix'], ['pk of u']]);
    expect(issues.map(({ code, line }) => [code, line])).toEqual([
      ['option-ignored', 7],
      ['option-ignored', 8],
    ]);
  });

  test('postgresql: IS NULL takes a comment away', () => {
    const { data } = read(
      `CREATE TABLE t (a int); CREATE INDEX i ON t (a);
       COMMENT ON INDEX i IS 'x'; COMMENT ON INDEX i IS NULL;`,
      'postgresql',
    );
    expect(keyComments(data)).toEqual([['i', undefined]]);
  });

  test('mysql: the index of a foreign key stays when it has a comment', () => {
    const at = (comment: string) =>
      importDdl(
        `CREATE TABLE p (id int PRIMARY KEY);
         CREATE TABLE c (p_id int, KEY fk_c (p_id)${comment}, CONSTRAINT fk_c FOREIGN KEY (p_id) REFERENCES p (id));`,
        'mysql',
        { subjectAreas: false },
      ).model!.entities.find(({ data }) => data.id === 'c')!.data.keys ?? [];
    expect(at('')).toEqual([]);
    expect(at(" COMMENT 'why'")).toMatchObject([
      { physical: { comment: 'why' } },
    ]);
  });

  test.each(both)('%s: DBML keeps the comments of keys', (dialect) => {
    const before = textOf(commentedModel(), dialect);
    const { text } = exportDbml(commentedModel(), dialect);
    expect(text).toContain("note: '기본 키'");
    const back = importDbml(text, { modelId: 'm' });
    expect(back.issues).toEqual([]);
    const lines = (all: string) =>
      all.split('\n').filter((line) => !line.startsWith('--'));
    expect(lines(textOf(back.model!, dialect))).toEqual(lines(before));
  });

  test('DBML for postgresql: the note of an index without a name is told', () => {
    const { issues } = importDbml(
      `Table t {\n a int\n indexes {\n a [note: 'x']\n }\n}`,
      { modelId: 'm', dialect: 'postgresql' },
    );
    expect(issues.map(({ message }) => message).join()).toContain('note');
  });

  test('ALTER: postgresql sets it, mysql leaves the statement as a comment', () => {
    const before = commentedModel();
    const result = createEditor(before).execute({
      type: 'key.update',
      entity: 'commented',
      id: 'ix',
      set: { physical: { comment: 'other' } },
    });
    if (!result.ok) throw new Error(result.message);
    // The name is kept: `set.physical` goes key by key.
    expect(result.model.entities[0]!.data.keys![2]!.physical).toEqual({
      name: 'c_ix',
      comment: 'other',
    });
    const pg = ddlAlter(before, result.model, 'postgresql');
    expect(pg.text).toContain(`\nCOMMENT ON INDEX "c_ix" IS 'other';`);
    expect([pg.statements, pg.warnings]).toEqual([1, []]);
    const my = ddlAlter(before, result.model, 'mysql');
    expect(my.text).toContain(
      "\n-- ALTER TABLE `commented` DROP INDEX `c_ix`, ADD INDEX `c_ix` (`a`, `b`) COMMENT 'other';",
    );
    expect([my.statements, my.commented]).toEqual([0, 1]);
    expect(my.warnings.map(({ code }) => code)).toEqual(['key-comment']);
  });
});
