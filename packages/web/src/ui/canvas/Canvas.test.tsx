import { cleanup, configure, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { example, openApp, renderWith, tearDownApps } from '../../testing/app';
import { Canvas } from './Canvas';

// happy-dom lays nothing out: the canvas is given a size to fit into.
beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(900);
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(700);
});
afterEach(() => {
  configure({ reactStrictMode: false });
  tearDownApps();
  vi.restoreAllMocks();
});

const transform = () =>
  document.querySelector<HTMLElement>('.react-flow__viewport')!.style.transform;

/** The viewport a tab opens at, once it has moved from React Flow's start. */
async function openedAt(strict: boolean) {
  const h = await openApp(example());
  // On the whole root, as main.tsx has it: inside one, effects run once.
  configure({ reactStrictMode: strict });
  renderWith(h, <Canvas />);
  await waitFor(() => expect(transform()).not.toContain('scale(1)'));
  const opened = transform();
  cleanup();
  return opened;
}

test('a tab opens fitted, under StrictMode (the development server) as without it', async () => {
  const plain = await openedAt(false);
  expect(await openedAt(true)).toBe(plain);
});
