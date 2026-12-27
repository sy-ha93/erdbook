import type { DiffItem } from '@erdmaker/core';
import type { AppState } from '../../state/store';

/** To the first thing `items` change: the tab shown may hold none of it (U-16). */
export function goToFirst(items: readonly DiffItem[], state: AppState): void {
  const entity = items.find(({ kind }) => kind === 'entity');
  const link = items.find(({ kind }) => kind === 'relationship');
  if (entity !== undefined) state.revealEntity(entity.id);
  else if (link !== undefined) state.revealRelationship(link.id);
  else {
    const area = items.find(
      ({ kind, id }) =>
        kind === 'subject-area' &&
        state.loaded?.model.subjectAreas.some(({ data }) => data.id === id),
    );
    if (area !== undefined) state.openTab(area.id);
  }
}
