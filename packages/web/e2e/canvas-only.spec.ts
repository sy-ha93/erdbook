import { expect, test, type Page } from '@playwright/test';
import { openArea, openExample } from './support/canvas';
import { idleState, whenIdle } from './support/idle';

/** Where the canvas is: React Flow's own transform. */
const place = async (page: Page) => {
  await whenIdle(page);
  return page
    .locator('.react-flow__viewport')
    .evaluate((element) => (element as HTMLElement).style.transform);
};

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
});
