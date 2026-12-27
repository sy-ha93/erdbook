import { useEffect, useRef, type RefObject } from 'react';
import { ChevronsIcon } from './icons';

/** A closed side panel's width: a 24px button with 4px around it. */
export const CLOSED_WIDTH = 32;

const NAMES = { left: '왼쪽', right: '오른쪽' } as const;

/**
 * Opens and closes a side panel by its buttons. The pressed one leaves the
 * page, so the focus goes to the other: both take `button` as their ref.
 */
export function usePanelToggle(
  open: boolean,
  setOpen: (open: boolean) => void,
): { button: RefObject<HTMLButtonElement | null>; turn: () => void } {
  const button = useRef<HTMLButtonElement>(null);
  const turned = useRef(false);
  useEffect(() => {
    if (turned.current) button.current?.focus();
    turned.current = false;
  }, [open]);
  return {
    button,
    turn: () => {
      turned.current = true;
      setOpen(!open);
    },
  };
}

/** The button that closes an open side panel, or opens a closed one. */
export function PanelToggle({
  side,
  open,
  button,
  onTurn,
}: {
  side: 'left' | 'right';
  open: boolean;
  button: RefObject<HTMLButtonElement | null>;
  onTurn: () => void;
}) {
  const label = `${NAMES[side]} 패널 ${open ? '닫기' : '열기'}`;
  return (
    <button
      ref={button}
      type="button"
      className="icon-button panel-toggle"
      data-testid={`${side}-panel-${open ? 'close' : 'open'}`}
      aria-label={label}
      aria-expanded={open}
      title={label}
      onClick={onTurn}
    >
      {/* It points where the panel's edge goes. */}
      <ChevronsIcon mirrored={(side === 'left') === open} />
    </button>
  );
}
