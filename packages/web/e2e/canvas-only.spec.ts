import { expect, test, type Page } from '@playwright/test';
import { idleView, openArea, openExample } from './support/canvas';
import { EXAMPLE } from './support/example';
import { opfsTexts } from './support/files';
import { idleState, whenIdle } from './support/idle';
import { toNumbers, writeOpfsFiles } from './support/opfs';

/** Where the canvas is: React Flow's own transform. */
const place = async (page: Page) => {
  await whenIdle(page);
  return page
    .locator('.react-flow__viewport')
    .evaluate((element) => (element as HTMLElement).style.transform);
};

const nodeOf = async (page: Page, id: string) =>
  (await idleView(page)).nodes.find((node) => node.id === id);

test.describe('보기 옵션과 ERD만 보기', () => {
  test.beforeEach(async ({ page }) => {
    await openExample(page);
    await openArea(page, 'sales');
    await whenIdle(page);
  });

  test('the legend and the minimap are put away, stay so over a reload, and come back', async ({
    page,
  }) => {
    const legend = page.getByTestId('legend');
    const minimap = page.getByTestId('minimap');
    await page.getByTestId('view-options').click();
    await page.getByTestId('view-legend').uncheck();
    await page.getByTestId('view-minimap').uncheck();
    await expect(legend).toHaveCount(0);
    await expect(minimap).toHaveCount(0);
    // What the legend offered is here now.
    await page.getByTestId('level-key').click();
    await expect(page.getByTestId('save-display')).toHaveCount(0);
    await page.getByTestId('view-options').click();
    await expect(page.getByTestId('save-display')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('view-legend')).toHaveCount(0);
    await expect(page.getByTestId('view-options')).toBeFocused();

    await whenIdle(page);
    await page.reload();
    await expect.poll(async () => (await idleState(page)).status).toBe('ready');
    await expect(legend).toHaveCount(0);
    await expect(minimap).toHaveCount(0);
    await page.getByTestId('view-options').click();
    await page.getByTestId('view-legend').check();
    await page.getByTestId('view-minimap').check();
    await expect(legend).toBeVisible();
    await expect(minimap).toBeVisible();
  });

  test('ERD만 보기: only the drawing, opened in the whole window; Escape brings all back as it was', async ({
    page,
  }) => {
    const bars = ['top-bar', 'left-panel', 'tab-bar', 'legend', 'minimap'];
    const before = await place(page);
    await page.getByTestId('legend-toggle').click();
    await page.getByTestId('canvas-only').click();
    for (const id of bars) await expect(page.getByTestId(id)).toBeHidden();
    await expect(page.getByTestId('panel-tab-attributes')).toBeHidden();
    const canvas = (await page.getByTestId('canvas').boundingBox())!;
    expect(canvas).toMatchObject({ x: 0, y: 0, ...page.viewportSize()! });
    expect(await place(page)).not.toBe(before);

    // A dialog still shows, and its Escape is its own.
    await page.getByTestId('node-order').locator('.entity-head').click();
    await page.keyboard.press('Delete');
    await expect(page.getByTestId('dialog-delete')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('dialog-delete')).toHaveCount(0);
    await expect(page.getByTestId('top-bar')).toBeHidden();

    await page.keyboard.press('Escape');
    for (const id of bars) await expect(page.getByTestId(id)).toBeVisible();
    expect(await place(page)).toBe(before);
    // Folded as it was.
    await expect(page.locator('#legend-items')).toHaveCount(0);
  });

  test('the search ends ERD만 보기 with the focus in its box; so does the button', async ({
    page,
  }) => {
    await page.getByTestId('canvas-only').click();
    await page.keyboard.press('Control+k');
    await expect(page.getByTestId('search-input')).toBeFocused();
    await expect(page.getByTestId('top-bar')).toBeVisible();
    await page.getByTestId('canvas-only').click();
    await expect(page.getByTestId('top-bar')).toBeHidden();
    await page.getByTestId('canvas-only').click();
    await expect(page.getByTestId('top-bar')).toBeVisible();
  });

  test('Escape with a box or the canvas held does not end it; the box is dropped where it was let go', async ({
    page,
  }) => {
    const before = await place(page);
    await page.getByTestId('canvas-only').click();
    const inside = await place(page);
    const { x, y } = (await nodeOf(page, 'address'))!;
    const zoom = Number(/scale\(([\d.]+)\)/.exec(inside)![1]);
    const head = (await page
      .getByTestId('node-address')
      .locator('.entity-head')
      .boundingBox())!;
    const from = { x: head.x + 20, y: head.y + 5 };
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + 10, from.y + 10, { steps: 3 });
    await page.mouse.move(from.x + 40, from.y + 40, { steps: 3 });
    await page.keyboard.press('Escape');
    await page.mouse.move(from.x + 41, from.y + 41);
    await expect(page.getByTestId('top-bar')).toBeHidden();
    await page.mouse.up();
    await whenIdle(page);
    const moved = (await nodeOf(page, 'address'))!;
    // The place is rounded, and the first 4px may be the drag's threshold.
    expect(Math.abs(moved.x - x - 41 / zoom)).toBeLessThan(10 / zoom);
    expect(Math.abs(moved.y - y - 41 / zoom)).toBeLessThan(10 / zoom);
    expect(await place(page)).toBe(inside);

    const box = (await page.getByTestId('canvas').boundingBox())!;
    await page.mouse.move(box.width / 2, box.height - 40);
    await page.mouse.down();
    await page.mouse.move(box.width / 2 + 50, box.height - 80, { steps: 3 });
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('top-bar')).toBeHidden();
    // Let go and Escape in one breath: React Flow tells of a pan's end a
    // moment later, when the view before is what is to be kept.
    await page.evaluate(() => {
      const released = { bubbles: true, view: window, buttons: 0 };
      const target = document.querySelector('.react-flow__pane')!;
      target.dispatchEvent(new PointerEvent('pointerup', released));
      target.dispatchEvent(new MouseEvent('mouseup', released));
      target.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      );
    });
    await page.mouse.up();
    await expect(page.getByTestId('top-bar')).toBeVisible();
    expect(await place(page)).toBe(before);
  });

  test('a tab opened in it opens anew after it, and the one before is where it was', async ({
    page,
  }) => {
    const sales = await place(page);
    await openArea(page, 'party');
    const party = await place(page);
    await openArea(page, 'sales');
    await page.getByTestId('canvas-only').click();
    await whenIdle(page);
    await page.evaluate(() => {
      location.hash = '#/m/./area/party';
    });
    await expect
      .poll(async () => (await idleState(page)).activeTab)
      .toBe('party');
    expect(await place(page)).not.toBe(party);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('top-bar')).toBeVisible();
    expect(await place(page)).toBe(party);
    await openArea(page, 'sales');
    expect(await place(page)).toBe(sales);
  });

  test('turned off and on at once, it still goes back to the place before', async ({
    page,
  }) => {
    const before = await place(page);
    const button = page.getByTestId('canvas-only');
    await button.click();
    await whenIdle(page);
    await button.evaluate((element: HTMLElement) => {
      element.click();
      return new Promise<void>((resolve) =>
        requestAnimationFrame(() => {
          document
            .querySelector<HTMLElement>('[data-testid="canvas-only"]')!
            .click();
          resolve();
        }),
      );
    });
    await expect(page.getByTestId('top-bar')).toBeHidden();
    await whenIdle(page);
    await button.click();
    expect(await place(page)).toBe(before);
  });

  test('a model that cannot be read ends it for good', async ({ page }) => {
    await page.getByTestId('canvas-only').click();
    await whenIdle(page);
    const good = (await opfsTexts(page, EXAMPLE))['model.yaml']!;
    const write = (text: string) =>
      writeOpfsFiles(page, EXAMPLE, { 'model.yaml': toNumbers(text) });
    const status = async () => (await idleState(page)).status;
    await write('id: [');
    await expect.poll(status, { timeout: 15_000 }).toBe('model-error');
    await expect(page.getByTestId('top-bar')).toBeVisible();
    await write(good);
    await expect.poll(status, { timeout: 15_000 }).toBe('ready');
    await expect(page.getByTestId('top-bar')).toBeVisible();
  });

  test('the options close on Escape after a press on their edge, and when the focus leaves', async ({
    page,
  }) => {
    const items = page.locator('#view-options-items');
    await page.getByTestId('view-options').click();
    await items.click({ position: { x: 3, y: 3 } });
    await page.keyboard.press('Escape');
    await expect(items).toHaveCount(0);
    await page.getByTestId('view-options').click();
    await page.keyboard.press('Control+k');
    await expect(items).toHaveCount(0);
  });
});
