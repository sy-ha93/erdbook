import type { SqlserverSession } from '../ddl/connect.js';

/** Takes every view and table of the database away, and the schemas a test made. */
export const dropAll = `
DECLARE @sql nvarchar(max) = N'';
SELECT @sql += N'ALTER TABLE ' + QUOTENAME(SCHEMA_NAME(schema_id)) + N'.' + QUOTENAME(OBJECT_NAME(parent_object_id)) + N' DROP CONSTRAINT ' + QUOTENAME(name) + N';' FROM sys.foreign_keys;
SELECT @sql += N'DROP VIEW ' + QUOTENAME(SCHEMA_NAME(schema_id)) + N'.' + QUOTENAME(name) + N';' FROM sys.views;
SELECT @sql += N'DROP TABLE ' + QUOTENAME(SCHEMA_NAME(schema_id)) + N'.' + QUOTENAME(name) + N';' FROM sys.tables;
SELECT @sql += N'DROP SCHEMA ' + QUOTENAME(name) + N';' FROM sys.schemas WHERE schema_id BETWEEN 5 AND 16383 AND name NOT IN (SELECT DISTINCT SCHEMA_NAME(schema_id) FROM sys.types WHERE is_user_defined = 1);
EXEC(@sql);`;

const table = `SCHEMA_NAME(t.schema_id) + N'.' + t.name`;

/** Every column, key, foreign key and description of the user's tables, a line each. */
export async function sqlserverCatalog(
  session: SqlserverSession,
  ordered = true,
): Promise<string[]> {
  const rows = await session.batch<{ line: string }>(`
SELECT line FROM (
  SELECT CONCAT(N'column ', ${table}, N'.', c.name, N' ', ${ordered ? 'c.column_id' : `N''`}, N' ', TYPE_NAME(c.user_type_id), N'(', c.max_length, N',', c.precision, N',', c.scale, N') null=', c.is_nullable,
    N' identity=', CAST(i.seed_value AS nvarchar(20)), N'/', CAST(i.increment_value AS nvarchar(20)), N' guid=', c.is_rowguidcol, N' sparse=', c.is_sparse,
    N' computed=', k.definition, N'/', k.is_persisted, N' default=', REPLACE(d.definition, N'(N''', N'('''), N' ', c.collation_name) COLLATE DATABASE_DEFAULT AS line
  FROM sys.tables t JOIN sys.columns c ON c.object_id = t.object_id
  LEFT JOIN sys.identity_columns i ON i.object_id = c.object_id AND i.column_id = c.column_id
  LEFT JOIN sys.computed_columns k ON k.object_id = c.object_id AND k.column_id = c.column_id
  LEFT JOIN sys.default_constraints d ON d.object_id = c.default_object_id
  UNION ALL
  SELECT CONCAT(N'index ', ${table}, N' ', x.name, N' pk=', x.is_primary_key, N' unique=', x.is_unique, N' (',
    (SELECT STRING_AGG(c.name, N', ') WITHIN GROUP (ORDER BY xc.key_ordinal) FROM sys.index_columns xc JOIN sys.columns c ON c.object_id = xc.object_id AND c.column_id = xc.column_id
     WHERE xc.object_id = x.object_id AND xc.index_id = x.index_id AND xc.is_included_column = 0), N')') COLLATE DATABASE_DEFAULT
  FROM sys.tables t JOIN sys.indexes x ON x.object_id = t.object_id WHERE x.name IS NOT NULL AND x.has_filter = 0
  UNION ALL
  SELECT CONCAT(N'foreign key ', ${table}, N' ', f.name, N' -> ', OBJECT_SCHEMA_NAME(f.referenced_object_id), N'.', OBJECT_NAME(f.referenced_object_id), N' ', f.delete_referential_action_desc, N' ', f.update_referential_action_desc, N' (',
    (SELECT STRING_AGG(CONCAT(COL_NAME(fc.parent_object_id, fc.parent_column_id), N'=', COL_NAME(fc.referenced_object_id, fc.referenced_column_id)), N', ') WITHIN GROUP (ORDER BY fc.constraint_column_id)
     FROM sys.foreign_key_columns fc WHERE fc.constraint_object_id = f.object_id), N')') COLLATE DATABASE_DEFAULT
  FROM sys.tables t JOIN sys.foreign_keys f ON f.parent_object_id = t.object_id
  UNION ALL
  SELECT CONCAT(N'comment ', ${table}, N' ', p.class, N' ', CASE p.class WHEN 7 THEN (SELECT x.name FROM sys.indexes x WHERE x.object_id = p.major_id AND x.index_id = p.minor_id) ELSE COL_NAME(p.major_id, p.minor_id) END, N' ', CAST(p.value AS nvarchar(max))) COLLATE DATABASE_DEFAULT
  FROM sys.tables t JOIN sys.extended_properties p ON p.major_id = t.object_id AND p.class IN (1, 7)
) all_lines`);
  return rows.map(({ line }) => line).sort();
}
