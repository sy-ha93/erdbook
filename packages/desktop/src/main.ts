import {
  app,
  BrowserWindow,
  dialog,
  Menu,
  type MenuItemConstructorOptions,
  net,
  protocol,
  session,
  shell,
} from 'electron';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isOwn, isWebLink, ORIGIN, pageFile } from './pages.js';

/**
 * The desktop program (`docs/specs/desktop.md`): the built web app in a
 * window of its own. The page has no more than a browser gives it, so it
 * gets no preload and no Node.
 */

const PAGES = app.isPackaged
  ? join(process.resourcesPath, 'web')
  : join(import.meta.dirname, '../../web/dist');

/** How long a closing window waits for the files being written. */
const CLOSE_WAIT = 5000;

/**
 * What the page may do besides what needs no permission. A folder: the page
 * holds only those the user picked or dropped, and Electron keeps no grant
 * past the last window, so saying no would close them for good.
 */
const ALLOWED: ReadonlySet<string> = new Set([
  'fileSystem',
  'clipboard-sanitized-write',
  // The AI servers on this computer or the network (Ollama, LM Studio).
  'local-network',
  'local-network-access',
  'loopback-network',
]);

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'app',
    privileges: { standard: true, secure: true, supportFetchAPI: true },
  },
]);

let win: BrowserWindow | undefined;

if (!app.requestSingleInstanceLock()) {
  // Two would write the same browser storage.
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win === undefined) return;
    if (win.isMinimized()) win.restore();
    win.focus();
  });
  app.on('web-contents-created', (_event, contents) => {
    contents.on('will-navigate', (event) => {
      if (!isOwn(event.url)) event.preventDefault();
    });
    contents.setWindowOpenHandler(({ url }) => {
      if (isWebLink(url)) void shell.openExternal(url);
      return { action: 'deny' };
    });
  });
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
  // Not awaited: Electron is ready only once this module has run to its end.
  void app.whenReady().then(() => {
    prepare();
    open();
    app.on('activate', () => {
      if (win === undefined) open();
    });
  });
}

function prepare(): void {
  Menu.setApplicationMenu(Menu.buildFromTemplate(menu()));
  protocol.handle('app', async ({ url }) => {
    const file = pageFile(PAGES, url);
    if (file === undefined) return new Response(null, { status: 404 });
    try {
      return await net.fetch(pathToFileURL(file).href);
    } catch {
      return new Response(null, { status: 404 });
    }
  });
  const { defaultSession } = session;
  defaultSession.setPermissionCheckHandler(
    (_contents, permission, origin) => ALLOWED.has(permission) && isOwn(origin),
  );
  defaultSession.setPermissionRequestHandler(
    (_contents, permission, answer, details) => {
      answer(ALLOWED.has(permission) && isOwn(details.requestingUrl));
    },
  );
  // Without these the save window is titled with the page's own address of the file.
  defaultSession.on('will-download', (_event, item) => {
    item.setSaveDialogOptions({
      title: '저장',
      defaultPath: join(app.getPath('downloads'), item.getFilename()),
    });
  });
  // The home folder, the root of a drive, the system's own folders.
  defaultSession.on(
    'file-system-access-restricted',
    (_event, details, answer) => {
      const asked = {
        type: 'warning' as const,
        title: app.name,
        message: '이 폴더는 열 수 없습니다',
        detail: `${details.path}\n\n시스템 폴더나 홈 폴더 전체는 열지 않습니다. 그 안에 폴더를 만들어 고르세요.`,
        buttons: ['다른 폴더 고르기', '취소'],
        defaultId: 0,
        cancelId: 1,
      };
      void (
        win === undefined
          ? dialog.showMessageBox(asked)
          : dialog.showMessageBox(win, asked)
      ).then(({ response }) => {
        answer(response === 0 ? 'tryAgain' : 'deny');
      });
    },
  );
}

function open(): void {
  const made = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 600,
    backgroundColor: '#eef0f4',
    autoHideMenuBar: true,
    show: false,
  });
  win = made;
  made.once('ready-to-show', () => made.show());
  made.on('closed', () => {
    win = undefined;
  });
  made.on('close', (event) => {
    event.preventDefault();
    void mayClose(made).then((may) => {
      if (may) made.destroy();
    });
  });
  void made.loadURL(`${ORIGIN}/`);
}

/** Once the files are written; the user is asked when an edit could not be. */
async function mayClose(from: BrowserWindow): Promise<boolean> {
  const unsaved = await Promise.race([
    from.webContents
      .executeJavaScript(
        'window.__erd.whenIdle().then(() => window.__erd.state().edit.pending)',
      )
      .catch(() => false),
    new Promise((done) => setTimeout(() => done(true), CLOSE_WAIT)),
  ]);
  if (unsaved !== true || from.isDestroyed()) return true;
  const { response } = await dialog.showMessageBox(from, {
    type: 'warning',
    title: app.name,
    message: '파일에 저장하지 못한 편집이 있습니다',
    detail: '지금 닫으면 그 편집은 사라집니다.',
    buttons: ['돌아가기', '버리고 닫기'],
    defaultId: 0,
    cancelId: 0,
  });
  return response === 1;
}

/** Undo and redo are the page's own: its keys work without an item here. */
function menu(): MenuItemConstructorOptions[] {
  const mac = process.platform === 'darwin';
  return [
    ...(mac ? [{ role: 'appMenu' as const }] : []),
    {
      label: '파일',
      submenu: [
        mac
          ? { role: 'close', label: '창 닫기' }
          : { role: 'quit', label: '끝내기' },
      ],
    },
    {
      label: '편집',
      submenu: [
        { role: 'cut', label: '잘라내기' },
        { role: 'copy', label: '복사' },
        { role: 'paste', label: '붙여넣기' },
        { role: 'selectAll', label: '모두 선택' },
      ],
    },
    {
      label: '보기',
      submenu: [
        { role: 'reload', label: '새로고침' },
        { type: 'separator' },
        { role: 'resetZoom', label: '글자 크기 되돌리기' },
        { role: 'zoomIn', label: '크게' },
        { role: 'zoomOut', label: '작게' },
        { type: 'separator' },
        { role: 'togglefullscreen', label: '전체 화면' },
        { role: 'toggleDevTools', label: '개발자 도구' },
      ],
    },
  ];
}
