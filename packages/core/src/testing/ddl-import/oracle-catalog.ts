import type { OracleSession } from '../ddl/connect.js';

export async function dropTables(session: OracleSession): Promise<void> {
  for (const { n } of await session.query<{ n: string }>(
    'SELECT table_name AS "n" FROM user_tables',
  )) {
    await session.query(`DROP TABLE "${n}" CASCADE CONSTRAINTS PURGE`);
  }
}
/** Every column, key, foreign key, index and comment, a line each. */
export async function oracleCatalog(session: OracleSession): Promise<string[]> {
  const one = (text: string) =>
    session.query<Record<string, unknown>>(text).then((rows) =>
      rows.map((row) =>
        Object.values(row)
          .map((value) => String(value).trim())
          .join(' | '),
      ),
    );
  const made = `CASE WHEN REGEXP_LIKE(%, '^SYS_') THEN 'SYS' ELSE % END`;
  const named = (name: string) => made.replaceAll('%', name);
  const lines = [
    ...(await one(
      `SELECT 'column', c.table_name, c.column_name, c.data_type, c.data_length, c.char_used, c.data_precision, c.data_scale, c.nullable, c.identity_column, c.virtual_column, c.hidden_column, c.data_default
       FROM user_tab_cols c JOIN user_tables t ON t.table_name = c.table_name WHERE c.user_generated = 'YES'`,
    )),
    ...(await one(
      `SELECT 'identity', table_name, column_name, generation_type, identity_options FROM user_tab_identity_cols`,
    )),
    ...(await one(
      `SELECT 'constraint', c.table_name, c.constraint_type, ${named('c.constraint_name')} AS name, c.delete_rule, r.table_name AS parent,
         (SELECT LISTAGG(k.column_name, ',') WITHIN GROUP (ORDER BY k.position) FROM user_cons_columns k WHERE k.constraint_name = c.constraint_name) AS cols
       FROM user_constraints c LEFT JOIN user_constraints r ON r.constraint_name = c.r_constraint_name
       WHERE c.constraint_type IN ('P', 'U', 'R')`,
    )),
    ...(await one(
      `SELECT 'index', i.table_name, ${named('i.index_name')} AS name, i.uniqueness,
         (SELECT LISTAGG(k.column_name, ',') WITHIN GROUP (ORDER BY k.column_position) FROM user_ind_columns k WHERE k.index_name = i.index_name) AS cols
       FROM user_indexes i WHERE i.index_type <> 'LOB'`,
    )),
    ...(await one(
      `SELECT 'comment', table_name, column_name, comments FROM user_col_comments WHERE comments IS NOT NULL`,
    )),
    ...(await one(
      `SELECT 'comment', table_name, comments FROM user_tab_comments WHERE comments IS NOT NULL`,
    )),
  ];
  return lines.sort();
}
