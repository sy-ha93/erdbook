import { Panel } from '@xyflow/react';
import { canvasAlone } from '../canvas-only';
import { AloneIcon, MinusIcon, PlusIcon } from '../icons';
import { useApp } from '../store-context';
import { ViewOptions } from './ViewOptions';

/**
 * The buttons in the canvas's upper right: zoom, so the keyboard can too
 * (FR-14), "ERD만 보기" and, with the bars in sight, "보기 옵션".
 */
export function ZoomButtons({
  onZoomIn,
  onZoomOut,
}: {
  onZoomIn: () => void;
  onZoomOut: () => void;
}) {
  const alone = useApp(canvasAlone);
  const setCanvasOnly = useApp((state) => state.setCanvasOnly);
  return (
    <Panel position="top-right" className="zoom-buttons">
      <button
        type="button"
        className="zoom-button"
        data-testid="zoom-in"
        aria-label="확대"
        title="확대"
        onClick={onZoomIn}
      >
        <PlusIcon />
      </button>
      <button
        type="button"
        className="zoom-button"
        data-testid="zoom-out"
        aria-label="축소"
        title="축소"
        onClick={onZoomOut}
      >
        <MinusIcon />
      </button>
      <button
        type="button"
        className="zoom-button"
        data-testid="canvas-only"
        aria-label={alone ? '메뉴 다시 보기' : 'ERD만 보기'}
        title={alone ? '메뉴 다시 보기 (Esc)' : 'ERD만 보기'}
        onClick={() => setCanvasOnly(!alone)}
      >
        <AloneIcon back={alone} />
      </button>
      {!alone && <ViewOptions />}
    </Panel>
  );
}
