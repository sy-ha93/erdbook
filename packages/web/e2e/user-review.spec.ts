import { expect, test } from '@playwright/test';
import { idleView, openExample } from './support/canvas';
import { idleState, whenIdle } from './support/idle';

test.describe('사용자 관점 검수 (docs/specs/user-review.md)', () => {
  test('FR-08: the legend hides the other areas’ entities, and shows them again', async ({
    page,
  }) => {
    await openExample(page);
    await page.evaluate(() => {
      location.hash = '#/m/./area/sales';
    });
    await whenIdle(page);
    const ghosts = async () =>
      (await idleView(page)).nodes.filter(({ kind }) => kind === 'ghost')
        .length;
    const before = await ghosts();
    expect(before).toBeGreaterThan(0);
    await page.getByTestId('toggle-outside').click();
    await expect.poll(ghosts).toBe(0);
    await page.getByTestId('toggle-outside').click();
    await expect.poll(ghosts).toBe(before);
  });

  test('both side panels close to a strip, the canvas takes their room, and they stay closed over a reload', async ({
    page,
  }) => {
    await openExample(page);
    await whenIdle(page);
    const width = async () =>
      (await page.getByTestId('canvas').boundingBox())!.width;
    const before = await width();
    // Scrolled to its end, the panel keeps its tabs and button in sight, and
    // its place over a close.
    await page.setViewportSize({ width: 1280, height: 500 });
    const content = page.locator('#left-panel-content');
    const end = await content.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
      return element.scrollTop;
    });
    expect(end).toBeGreaterThan(0);
    const button = (await page.getByTestId('left-panel-close').boundingBox())!;
    const bar = (await page.getByTestId('top-bar').boundingBox())!;
    expect(button.y).toBeGreaterThanOrEqual(bar.y + bar.height);
    await page.getByTestId('left-panel-close').click();
    await page.getByTestId('left-panel-open').click();
    expect(await content.evaluate((element) => element.scrollTop)).toBe(end);
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.getByTestId('left-panel-close').click();
    expect(await width()).toBe(before + 300 - 32);
    await expect(page.getByTestId('tree-all')).toBeHidden();
    await page.getByTestId('right-panel-close').click();
    // The right panel's 1px border is inside its strip.
    expect(await width()).toBe(before + 300 - 32 + 420 + 1 - 32);
    await whenIdle(page);
    await page.reload();
    await expect.poll(async () => (await idleState(page)).status).toBe('ready');
    await expect(page.getByTestId('left-panel-open')).toBeVisible();
    await expect(page.getByTestId('right-panel-open')).toBeVisible();
    // The search opens the left one.
    await page.keyboard.press('Control+k');
    await expect(page.getByTestId('search-input')).toBeFocused();
    await expect(page.getByTestId('tree-all')).toBeVisible();
  });

  test('FR-08: the example opens readable, every box of its first tab in sight where the window allows (U-23)', async ({
    page,
  }) => {
    /** The entity boxes and ghosts of the tab that are wholly in the canvas. */
    const inSight = async () => {
      const canvas = (await page.locator('.react-flow').boundingBox())!;
      const seen: string[] = [];
      for (const box of await page.locator('.react-flow__node').all()) {
        const at = (await box.boundingBox())!;
        if (
          at.x >= canvas.x &&
          at.x + at.width <= canvas.x + canvas.width &&
          at.y >= canvas.y &&
          at.y + at.height <= canvas.y + canvas.height
        ) {
          seen.push((await box.getAttribute('data-id'))!);
        }
      }
      return seen.sort();
    };
    await page.setViewportSize({ width: 1600, height: 900 });
    await openExample(page);
    const all = (await idleView(page)).nodes.map(({ id }) => id).sort();
    expect(await inSight()).toEqual(all);
    expect((await idleState(page)).tier).toBe('full');

    // Narrower, the whole would have no texts: from the left at zoom 0.5.
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.reload();
    await expect.poll(async () => (await idleState(page)).status).toBe('ready');
    expect((await idleState(page)).zoom).toBe(0.5);
    const seen = await inSight();
    expect(seen).toContain('category');
    expect(seen).toContain('product');
    expect(seen.length).toBeLessThan(all.length);
    // The button still shows it whole.
    await page.getByTestId('fit-view').click();
    await whenIdle(page);
    expect(await inSight()).toEqual(all);
  });
});
