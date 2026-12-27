import {
  ddlDialects,
  ddlPrerequisites,
  exportDbml,
  exportDdl,
  exportMermaid,
  importDbml,
  importDdl,
  slugify,
  type DbmlImportIssue,
  type DdlExport,
  type DdlImport,
  type DdlPrerequisites,
  type DdlImportIssue,
  type ReadonlyModel,
} from '@erdbook/core';

/** The dialects written as DBML (ddl-screen FR-01). */
export type Dialect = 'postgresql' | 'mysql';
/** The dialects whose DDL is written and read. */
export type ExportDialect = keyof typeof ddlDialects;
/** Those an `ALTER` is drafted for. */
export type AlterDialect = Exclude<ExportDialect, 'sqlite'>;

const isDialect = (name: string): name is Dialect =>
  name === 'postgresql' || name === 'mysql';

/** What the dialog exports (F15); the first two it imports too. */
export type Format = TextFormat | 'excel' | 'image' | 'html';
/** Those shown as a text first. */
export type TextFormat = 'ddl' | 'dbml' | 'mermaid';

/** The first of the model's targets the DDL is exported for; else PostgreSQL. */
export function exportDialectOf(
  model: ReadonlyModel | undefined,
): ExportDialect {
  for (const { dbms } of model?.manifest?.data.targets ?? []) {
    if (Object.hasOwn(ddlDialects, dbms)) return dbms as ExportDialect;
  }
  return 'postgresql';
}

/** The dialect of the `ALTER` draft when the model's is `dialect`. */
export const alterDialectFor = (dialect: ExportDialect): AlterDialect =>
  dialect === 'sqlite' ? 'postgresql' : dialect;

/** The dialect DBML is written in when the DDL's is `dialect`. */
export const dbmlDialectFor = (dialect: ExportDialect): Dialect =>
  isDialect(dialect) ? dialect : 'postgresql';

/** What only SQL Server's scripts have: a `GO` line, names in brackets, its own types and procedure. */
const SQLSERVER_MARKS =
  /^[ \t]*go[ \t]*\r?$|\bcreate\s+table\s+\[|\]\.\[|\bn(?:var)?char\s*\(|(?<!\bas\s)\bidentity\s*\(\s*-?\d|\buniqueidentifier\b|\bdatetime2\b|\bsp_addextendedproperty\b/im;

/** What only Oracle's scripts have: its own types and where a table is kept. */
const ORACLE_MARKS =
  /\bn?varchar2\s*\(|\bnumber\s*\(\s*[\d*]|"\s+number\b|\bsegment\s+creation\b/i;

/** What only SQLite's scripts have. */
const SQLITE_MARKS =
  /\bautoincrement\b|\bwithout\s+rowid\b|^[ \t]*pragma[ \t]+(?:\w+\.)?(?:application_id|auto_vacuum|defer_foreign_keys|encoding|foreign_keys|journal_mode|legacy_alter_table|page_size|recursive_triggers|synchronous|user_version|writable_schema)\b|\bsqlite_(?:schema|master|sequence|stat\d)\b/im;

/** The line this program writes over a DDL. */
const OWN_MARK = /^-- dialect: (\w+)\r?$/m;

/** Texts and comments, where `number (10` may be said of anything. */
const TEXTS = /'[^']*'|--[^\n]*|\/\*[\s\S]*?\*\//g;

/** The DBMS whose own marks a DDL text has: MySQL's are a quoting backtick and a table's engine. */
export function guessDialect(text: string): ExportDialect {
  const own = OWN_MARK.exec(text)?.[1];
  if (own !== undefined && Object.hasOwn(ddlDialects, own)) {
    return own as ExportDialect;
  }
  const code = text.replace(TEXTS, ' ');
  if (/\)[^;()']*\bengine\s*=/i.test(text)) return 'mysql';
  if (ORACLE_MARKS.test(code)) return 'oracle';
  if (SQLITE_MARKS.test(code.replace(/`[^`]*`/g, ' '))) return 'sqlite';
  if (/`|\bengine\s*=/i.test(text)) return 'mysql';
  return SQLSERVER_MARKS.test(text) ? 'sqlserver' : 'postgresql';
}

/** Whether the text is DBML: an element that opens a block. */
export const isDbml = (text: string): boolean =>
  /^\s*(?:table|project|enum|ref|tablegroup)\b[^;(]*\{/im.test(text);

/** The DBMS a DBML text names, PostgreSQL when it names none: the core's own reading of it. */
export const dbmlDialect = (text: string): Dialect =>
  importDbml(text, { subjectAreas: false }).dialect;

const EXTENSION = {
  dbml: 'dbml',
  mermaid: 'mmd',
  excel: 'xlsx',
  html: 'html',
  svg: 'svg',
  png: 'png',
  pdf: 'pdf',
};

/** The name the exported file is saved under; `area` for a picture of one subject area. */
export function exportFileName(
  model: ReadonlyModel,
  kind: 'ddl' | keyof typeof EXTENSION,
  dialect?: ExportDialect,
  area?: string,
): string {
  const id = model.manifest?.data.id ?? 'model';
  const extension = kind === 'ddl' ? `${dialect}.sql` : EXTENSION[kind];
  return `${id}${area === undefined ? '' : `.${area}`}.${extension}`;
}

export interface ExportedText {
  text: string;
  issues: DdlExport['issues'];
  /** What the database must have before the DDL runs. */
  prerequisites?: DdlPrerequisites;
  /** Of the DDL and the DBML. */
  counts?: DdlExport['counts'];
}

/** The open model as a text in `format`. */
export function exportText(
  model: ReadonlyModel,
  format: TextFormat,
  dialect: ExportDialect,
  names: 'logical' | 'physical',
): ExportedText {
  if (format === 'ddl') {
    return {
      ...exportDdl(model, ddlDialects[dialect]),
      prerequisites: ddlPrerequisites(model, ddlDialects[dialect]),
    };
  }
  if (format === 'dbml') return exportDbml(model, dbmlDialectFor(dialect));
  return { text: exportMermaid(model, { names, dialect }), issues: [] };
}

export interface ReadText {
  model?: DdlImport['model'];
  issues: readonly (DdlImportIssue | DbmlImportIssue)[];
  counts: Omit<DdlImport['counts'], 'statements'>;
  /** Statements of a DDL that were not read. */
  skipped: number;
}

/** The core's import with the model named as the CLI names it (its FR-13). */
export function readText(
  text: string,
  format: 'ddl' | 'dbml',
  dialect: ExportDialect,
  name: string,
): ReadText {
  const modelName = name.trim() || 'model';
  const options = { modelName, modelId: slugify(modelName) || 'model' };
  if (format === 'dbml') {
    const read = importDbml(text, {
      ...options,
      dialect: dbmlDialectFor(dialect),
    });
    return { ...read, skipped: 0 };
  }
  const result = importDdl(text, dialect, options);
  const { unparsed, unsupported } = result.counts.statements;
  return { ...result, skipped: unparsed + unsupported };
}
