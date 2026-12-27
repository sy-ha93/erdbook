import { isChangesetId } from './ids.js';
import { joinPath } from './util.js';

/** The folder of a model's changesets. */
export function changesetsDir(modelDir: string): string {
  return joinPath(modelDir, '.erdbook/changesets');
}

/**
 * `<model>/.erdbook/changesets/<id>.json` (FR-03). Throws a `TypeError`
 * when `id` is not a changeset id, so no other path can be made from it.
 */
export function changesetPath(modelDir: string, id: string): string {
  if (!isChangesetId(id)) {
    throw new TypeError(`Not a changeset id: ${JSON.stringify(id)}`);
  }
  return joinPath(changesetsDir(modelDir), `${id}.json`);
}

/** `<model>/.erdbook/.gitignore` (decision 8). */
export function gitignorePath(modelDir: string): string {
  return joinPath(modelDir, '.erdbook/.gitignore');
}
