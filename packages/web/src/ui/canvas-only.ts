import { useEffect } from 'react';
import type { AppState } from '../state/store';
import { itemShown } from './dictionary/DictionaryPane';
import { modalOpen, typing } from './shortcuts';
import { useAppStore } from './store-context';

/**
 * "ERD만 보기" is on and there is a canvas to show: without one (a model that
 * cannot be read, a dictionary item over it) the bars are there again.
 */
export const canvasAlone = (state: AppState): boolean =>
  state.canvasOnly &&
  state.status === 'ready' &&
  state.loaded !== null &&
  state.activeTab !== null &&
  !itemShown(state);

/** Escape brings the bars and panels back, unless it is something else's. */
export function useCanvasOnlyKey(): void {
  const store = useAppStore();
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (!canvasAlone(store.getState())) return;
      if (modalOpen() || typing(event.target)) return;
      // A relationship half drawn is what this Escape gives up (F11).
      if (document.querySelector('[data-testid="connecting"]') !== null) return;
      store.getState().setCanvasOnly(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [store]);
}
