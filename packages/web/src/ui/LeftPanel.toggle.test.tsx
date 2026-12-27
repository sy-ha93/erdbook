import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import {
  change,
  example,
  openApp,
  renderWith,
  tearDownApps,
} from '../testing/app';
import { DEFAULT_WINDOW_WIDTH, setWindowWidth } from '../testing/viewport';
import { Shell } from './Shell';

vi.mock('./canvas/Canvas', () => ({
  Canvas: () => <div data-testid="canvas-stub" />,
}));

afterEach(tearDownApps);
afterEach(() => setWindowWidth(DEFAULT_WINDOW_WIDTH));

const by = (id: string) => screen.getByTestId(id);
const click = (id: string) => act(() => fireEvent.click(by(id)));

async function shell(files = example()) {
  const h = await openApp(files);
  renderWith(h, <Shell />);
  return { h, open: () => h.store.getState().leftPanelOpen };
}

test('closed, the panel is a strip with the open button; the focus goes from one button to the other', async () => {
  const { open } = await shell();
  expect(by('left-panel').style.width).toBe('300px');
  click('left-panel-close');
  expect(open()).toBe(false);
  expect(by('left-panel').style.width).toBe('32px');
  expect(by('left-tab-model').closest('[hidden]')).not.toBeNull();
  expect(by('search-input').closest('[hidden]')).not.toBeNull();
  expect(document.activeElement).toBe(by('left-panel-open'));
  click('left-panel-open');
  expect(by('left-panel').style.width).toBe('300px');
  expect(by('search-input').closest('[hidden]')).toBeNull();
  expect(document.activeElement).toBe(by('left-panel-close'));
});

test('the search (Ctrl+K, the bar’s button) opens it with the focus in the box', async () => {
  const { open } = await shell();
  click('left-panel-close');
  act(() => void fireEvent.keyDown(window, { key: 'k', ctrlKey: true }));
  expect(open()).toBe(true);
  expect(document.activeElement).toBe(by('search-input'));
  click('left-panel-close');
  click('focus-search');
  expect(document.activeElement).toBe(by('search-input'));
});

test('a dictionary item shown, made or put away leaves it closed', async () => {
  const { h, open } = await shell();
  click('left-panel-close');
  for (const item of [{ id: 'customer' }, { create: '' }, null]) {
    change(() => h.store.getState().openDictionary('word', item));
    expect(open()).toBe(false);
  }
});

test('choosing an entity keeps it closed', async () => {
  const { h, open } = await shell();
  click('left-panel-close');
  change(() => h.store.getState().revealEntity('order'));
  expect(open()).toBe(false);
});

test('closed, it still tells how many changesets wait', async () => {
  await shell({
    ...example(),
    '.erdmaker/changesets/c1.json': JSON.stringify({
      version: 1,
      model: 'shop',
      title: '쿠폰',
      createdAt: '2026-12-24T00:00:00Z',
      commands: [{ type: 'entity.create', id: 'coupon', name: '쿠폰' }],
    }),
  });
  await waitFor(() => by('changesets-count'));
  expect(screen.queryByTestId('left-panel-count')).toBeNull();
  click('left-panel-close');
  expect(by('left-panel-count').textContent).toBe('1');
});

test('the right panel may take the room the closed one leaves', async () => {
  // 1,024 − 300 − 360 − 1 = 363; with a 32px strip 631, so the 420 fits.
  setWindowWidth(1024);
  await shell();
  expect(by('right-panel').style.width).toBe('363px');
  click('left-panel-close');
  expect(by('right-panel').style.width).toBe('420px');
});
