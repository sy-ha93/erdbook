import type { DdlKey, DdlTable } from '../types.js';

/** The keys of a table in the order of the text. */
export const keysIn = (table: DdlTable): DdlKey[] => [
  ...(table.primaryKey === undefined ? [] : [table.primaryKey]),
  ...table.uniqueKeys,
  ...table.indexes,
];
