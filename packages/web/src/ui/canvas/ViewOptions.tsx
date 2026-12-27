import { useEffect, useRef, useState } from 'react';
import { EyeIcon } from '../icons';
import { Check } from '../right/Check';
import { useApp } from '../store-context';
import { SaveDisplay } from './Legend';

/** What the canvas shows besides the drawing: the legend, the minimap, the other areas' boxes. */
export function ViewOptions() {
  const [open, setOpen] = useState(false);
  const place = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const legend = useApp((state) => state.legendShown);
  const minimap = useApp((state) => state.minimapShown);
  const outside = useApp((state) => state.outside);
  const setLegend = useApp((state) => state.setLegendShown);
  const setMinimap = useApp((state) => state.setMinimapShown);
  const setOutside = useApp((state) => state.setOutside);

  // A press elsewhere closes it (capture: the canvas keeps its presses).
  useEffect(() => {
    if (!open) return;
    const onPress = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        place.current?.contains(event.target) === false
      )
        setOpen(false);
    };
    window.addEventListener('pointerdown', onPress, true);
    return () => window.removeEventListener('pointerdown', onPress, true);
  }, [open]);

  const options = [
    { id: 'legend', label: '범례', on: legend, set: setLegend },
    { id: 'minimap', label: '미니맵', on: minimap, set: setMinimap },
    {
      id: 'outside',
      label: '다른 주제영역의 엔터티',
      on: outside,
      set: setOutside,
    },
  ];
  return (
    <div
      className="view-options"
      ref={place}
      // The focus gone on (Tab, the search) closes it as a press elsewhere does.
      onBlur={(event) => {
        if (
          event.relatedTarget !== null &&
          !event.currentTarget.contains(event.relatedTarget)
        )
          setOpen(false);
      }}
      onKeyDown={(event) => {
        if (!open || event.key !== 'Escape') return;
        event.stopPropagation();
        setOpen(false);
        button.current?.focus();
      }}
    >
      <button
        ref={button}
        type="button"
        className="zoom-button"
        data-testid="view-options"
        aria-label="보기 옵션"
        aria-expanded={open}
        aria-controls="view-options-items"
        title="보기 옵션"
        onClick={() => setOpen(!open)}
      >
        <EyeIcon />
      </button>
      {open && (
        <div
          className="view-options-items"
          id="view-options-items"
          role="group"
          // A press on its edge keeps the focus, and so Escape, in it.
          tabIndex={-1}
          aria-label="보기 옵션"
        >
          {options.map(({ id, label, on, set }) => (
            <label key={id}>
              <Check
                data-testid={`view-${id}`}
                locked={false}
                checked={on}
                onToggle={set}
              />
              {label}
            </label>
          ))}
          {/* The legend holds it while it is shown. */}
          {!legend && <SaveDisplay as="div" near="view-options" />}
        </div>
      )}
    </div>
  );
}
