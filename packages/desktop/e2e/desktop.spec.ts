import { _electron, expect, type Page, test } from '@playwright/test';
import { once } from 'node:events';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const DESKTOP = resolve(import.meta.dirname, '..');
const EXAMPLE = resolve(DESKTOP, '../../format/v0/examples/shop');
const ENTITY = 'customer';

/** What the page shows of itself, as the web app's own tests read it. */
interface Erd {
  whenIdle(): Promise<void>;
  execute(command: unknown): Promise<{ ok: boolean }>;
  state(): { edit: { permission: string; save: string } };
  model(): {
    entities: { data: { id: string; definition?: string } }[];
  } | null;
}
declare const window: { __erd: Erd };

let dir: string;
test.beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'erdbook-desktop-'));
  await cp(EXAMPLE, join(dir, 'shop'), { recursive: true });
});
test.afterEach(() => rm(dir, { recursive: true, force: true }));

async function start() {
  const app = await _electron.launch({
    cwd: DESKTOP,
    args: [
      '.',
      `--user-data-dir=${join(dir, 'data')}`,
      ...(process.platform === 'linux' ? ['--ozone-platform=headless'] : []),
      // The runners of GitHub do not let a program make its sandbox.
      ...(process.env.CI ? ['--no-sandbox'] : []),
    ],
  });
  const page = await app.firstWindow();
  await page.waitForFunction(() => window.__erd !== undefined);
  return { app, page };
}

const definition = (page: Page) =>
  page.evaluate(async (id) => {
    await window.__erd.whenIdle();
    return window.__erd.model()?.entities.find((one) => one.data.id === id)
      ?.data.definition;
  }, ENTITY);

/** The folder picker is the system's: a dropped folder comes to the page the same way. */
async function drop(page: Page, folder: string) {
  const cdp = await page.context().newCDPSession(page);
  const data = { items: [], files: [folder], dragOperationsMask: 1 };
  for (const type of ['dragEnter', 'dragOver', 'drop'] as const) {
    await cdp.send('Input.dispatchDragEvent', { type, x: 500, y: 400, data });
  }
}

test('a folder on disk: opened, edited, watched, and there again after a restart', async () => {
  const file = join(dir, 'shop/entities', `${ENTITY}.yaml`);
  let { app, page } = await start();
  await drop(page, join(dir, 'shop'));
  await page.waitForFunction(
    () => window.__erd.model()?.entities.length === 10,
  );

  const done = await page.evaluate(
    (id) =>
      window.__erd.execute({
        type: 'entity.update',
        id,
        set: { definition: 'from the desktop' },
      }),
    ENTITY,
  );
  expect(done.ok).toBe(true);
  expect(await definition(page)).toBe('from the desktop');
  expect(await page.evaluate(() => window.__erd.state().edit.save)).toBe(
    'saved',
  );
  const text = await readFile(file, 'utf8');
  expect(text).toContain('from the desktop');

  await writeFile(file, text.replace('from the desktop', 'from outside'));
  await expect
    .poll(() => definition(page), { timeout: 10_000 })
    .toBe('from outside');
  await app.close();

  ({ app, page } = await start());
  await expect
    .poll(() => definition(page), { timeout: 10_000 })
    .toBe('from outside');
  expect(await page.evaluate(() => window.__erd.state().edit.permission)).toBe(
    'granted',
  );
  await app.close();
});

test('closing: what is being typed is saved, a hidden window waits for nothing', async () => {
  const { app, page } = await start();
  await drop(page, join(dir, 'shop'));
  await page.waitForFunction(
    () => window.__erd.model()?.entities.length === 10,
  );
  const field = page.getByTestId('entity-field-definition');
  await page.getByTestId(`entity-row-${ENTITY}`).click();
  await field.fill('typed and not left');
  await app.evaluate(({ BrowserWindow, dialog }) => {
    // Told by the exit: a question would keep the app.
    dialog.showMessageBox = () => new Promise(() => {});
    const [win] = BrowserWindow.getAllWindows();
    win!.hide();
  });
  const closed = app.waitForEvent('close', { timeout: 3000 });
  await app
    .evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.close())
    .catch(() => undefined);
  await closed;
  expect(
    await readFile(join(dir, 'shop/entities', `${ENTITY}.yaml`), 'utf8'),
  ).toContain('typed and not left');
});

test('quitting ends the program on macOS too, where the last window does not', async () => {
  const { app } = await start();
  const closed = app.waitForEvent('close', { timeout: 5000 });
  await app
    .evaluate(({ app: electron }) => {
      Object.defineProperty(process, 'platform', { value: 'darwin' });
      electron.quit();
    })
    .catch(() => undefined);
  await closed;
});

test('the page has no Node, opens no window and stays on its own pages', async () => {
  let asked = 0;
  const server = createServer((_request, response) => {
    asked += 1;
    response.end('outside');
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  const { app, page } = await start();
  const found = await page.evaluate(async (away) => {
    const from = globalThis as unknown as Record<string, unknown> & {
      open(url: string): unknown;
      location: { href: string };
    };
    const node = [typeof from.require, typeof from.process];
    const opened = from.open(away);
    const outside = await fetch('app://erdbook/%2e%2e%2fpackage.json').then(
      (answer) => answer.status,
    );
    from.location.href = away;
    return { node, opened, outside };
  }, `http://127.0.0.1:${port}/`);
  expect(found).toEqual({
    node: ['undefined', 'undefined'],
    opened: null,
    outside: 404,
  });
  // Time for a move that is not stopped to be made.
  await new Promise((done) => setTimeout(done, 1000));
  expect(asked).toBe(0);
  expect(page.url()).toMatch(/^app:\/\/erdbook\//);
  expect(app.windows()).toHaveLength(1);
  await app.close();
  server.close();
});
