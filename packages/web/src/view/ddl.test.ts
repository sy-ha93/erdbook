import { describe, expect, test } from 'vitest';
import { guessDialect } from './ddl';
import { decodeText } from './decode';

describe('guessDialect', () => {
  test.each([
    ['CREATE TABLE `a` (b int)', 'mysql'],
    ['CREATE TABLE a (b int) ENGINE=InnoDB', 'mysql'],
    ['CREATE TABLE a (b int)\r\nGO\r\n', 'sqlserver'],
    ['CREATE TABLE `a` (b INTEGER PRIMARY KEY AUTOINCREMENT)', 'sqlite'],
    ['PRAGMA foreign_keys=OFF;\nCREATE TABLE a (b int);', 'sqlite'],
    [
      'create table a (b varchar2(9));\ncreate trigger t before insert on a declare\n  pragma autonomous_transaction;\nbegin null; end;',
      'oracle',
    ],
    ['CREATE TABLE `a` (`autoincrement` int)', 'mysql'],
    [
      "CREATE TABLE a (b int) ENGINE=InnoDB;\nINSERT INTO a VALUES ('it\\'s', 'autoincrement', 'b');",
      'mysql',
    ],
    ['CREATE TABLE a (b int); -- no autoincrement', 'postgresql'],
    ['-- model: a\n-- dialect: sqlite\n\nCREATE TABLE a (b int)', 'sqlite'],
    ['CREATE TABLE [a] (b int)', 'sqlserver'],
    ['create table a (b varchar2(9), c nchar(3))', 'oracle'],
    ['  CREATE TABLE "A"."B" ( "C" NUMBER(*,0))', 'oracle'],
    ['CREATE TABLE a (b date) SEGMENT CREATION DEFERRED', 'oracle'],
    [
      "CREATE TABLE a (b int); -- number (9)\nCOMMENT ON COLUMN a.b IS 'number (10 digits)'",
      'postgresql',
    ],
    [
      'ALTER TABLE a ALTER COLUMN b ADD GENERATED ALWAYS AS IDENTITY (\n  SEQUENCE NAME a_b_seq\n  START WITH 1);',
      'postgresql',
    ],
    ['ALTER TABLE a ADD b int GENERATED ALWAYS AS IDENTITY (1)', 'postgresql'],
    ['create table a (b nvarchar(9))', 'sqlserver'],
    ['create table a (b int identity (1, 1))', 'sqlserver'],
    [
      'CREATE TABLE a (b int GENERATED ALWAYS AS IDENTITY, c text[])',
      'postgresql',
    ],
    ["CREATE TABLE a (b text[] DEFAULT '{}'); -- go", 'postgresql'],
  ])('%s', (text, dialect) => {
    expect(guessDialect(text)).toBe(dialect);
  });
});

test('decodeText reads UTF-8, UTF-16 with its mark and CP949, and nothing else', () => {
  const of = (...bytes: number[]) => decodeText(new Uint8Array(bytes));
  expect(of(0xef, 0xbb, 0xbf, 0x61)).toEqual({ text: 'a', korean: false });
  expect(of(0xff, 0xfe, 0x00, 0xac)).toEqual({ text: '가', korean: false });
  expect(of(0xfe, 0xff, 0xac, 0x00)).toEqual({ text: '가', korean: false });
  expect(of(0xb0, 0xa1)).toEqual({ text: '가', korean: true });
  expect(of(0x61, 0x00)).toBeUndefined();
  expect(of()).toEqual({ text: '', korean: false });
});
