import type { DdlForeignKey } from './types.js';

/** What a referential action does when the parent goes or changes. */
interface Edge {
  from: string;
  to: string;
  /** Deleting the parent's row changes the child's: `row` deletes it, `columns` changes it. */
  delete?: 'row' | 'columns';
  update: boolean;
}

const acts = (text: string | undefined): boolean =>
  text !== undefined && text !== 'NO ACTION';

/**
 * The cascades of the foreign keys of a DBMS that lets one table be reached
 * by one path only (SQL Server, error 1785): from any table, a delete or an
 * update may come to a table once, the first table included. A deleted row
 * goes on as a delete, a changed one as an update. The rule is SQL Server
 * 2022's own answer to 847 made-up schemas (`docs/specs/ddl-sqlserver.md`).
 */
export class CascadePaths {
  readonly #out = new Map<string, Edge[]>();
  readonly #into = new Map<string, Edge[]>();

  /** Adds the foreign key's actions, or `false`, adding nothing, when they make a second path. */
  add(
    child: string,
    parent: string,
    { onDelete, onUpdate }: Pick<DdlForeignKey, 'onDelete' | 'onUpdate'>,
  ): boolean {
    const edge: Edge = { from: parent, to: child, update: acts(onUpdate) };
    if (acts(onDelete)) {
      edge.delete = onDelete === 'CASCADE' ? 'row' : 'columns';
    }
    if (edge.delete === undefined && !edge.update) return true;
    const out = this.#out.get(parent) ?? [];
    const into = this.#into.get(child) ?? [];
    this.#out.set(parent, out);
    this.#into.set(child, into);
    out.push(edge);
    into.push(edge);
    // Only a path that takes the new edge can be new.
    for (const start of this.#before(parent)) {
      if (!this.#twice(start, true) && !this.#twice(start, false)) continue;
      out.pop();
      into.pop();
      return false;
    }
    return true;
  }

  /** `table` and every table a path to it starts at. */
  #before(table: string): Set<string> {
    const found = new Set([table]);
    for (const one of found) {
      for (const { from } of this.#into.get(one) ?? []) found.add(from);
    }
    return found;
  }

  /** Whether a delete (or an update) of a row of `start` comes to a table twice. */
  #twice(start: string, deleted: boolean): boolean {
    const seen = new Set([start]);
    const rest = [{ table: start, deleted }];
    for (let at = rest.pop(); at !== undefined; at = rest.pop()) {
      for (const edge of this.#out.get(at.table) ?? []) {
        if (at.deleted ? edge.delete === undefined : !edge.update) continue;
        if (seen.has(edge.to)) return true;
        seen.add(edge.to);
        rest.push({
          table: edge.to,
          deleted: at.deleted && edge.delete === 'row',
        });
      }
    }
    return false;
  }
}
