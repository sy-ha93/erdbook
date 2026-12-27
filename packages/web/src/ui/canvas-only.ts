import { useEffect } from 'react';
import type { AppState } from '../state/store';
import { itemShown } from './dictionary/DictionaryPane';
import { modalOpen, typing } from './shortcuts';
import { useApp, useAppStore } from './store-context';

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

/**
 * Escape brings the bars and panels back, unless it is something else's; so
 * does the canvas going away (a model that cannot be read), for good.
 */
export function useCanvasOnlyKey(): void {
  const store = useAppStore();
  const gone = useApp((state) => state.canvasOnly && !canvasAlone(state));
  useEffect(() => {
    if (gone) store.getState().setCanvasOnly(false);
  }, [store, gone]);
  useEffect(() => {
    // A box, the canvas or a relationship's line is held: the view must not
    // move under it. A release outside the window shows in the next move.
    let held = false;
    const onPointer = (event: PointerEvent) => {
      held = event.type !== 'pointercancel' && event.buttons !== 0;
    };
    const POINTER = [
      'pointerdown',
      'pointermove',
      'pointerup',
      'pointercancel',
    ] as const;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (!canvasAlone(store.getState())) return;
      if (held || modalOpen() || typing(event.target)) return;
      store.getState().setCanvasOnly(false);
    };
    // The capture phase: d3 stops the canvas's own.
    for (const type of POINTER) window.addEventListener(type, onPointer, true);
    window.addEventListener('keydown', onKey);
    return () => {
      for (const type of POINTER)
        window.removeEventListener(type, onPointer, true);
      window.removeEventListener('keydown', onKey);
    };
  }, [store]);
}
