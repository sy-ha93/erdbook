import { isAbsolute, join, relative } from 'node:path';

/** The one origin of the app's own pages: where the browser storage is kept, so it never changes. */
export const ORIGIN = 'app://erdbook';

/** The file under `root` that `url` names, or `undefined` for one that is not the app's. */
export function pageFile(root: string, url: string): string | undefined {
  let path: string;
  try {
    const { protocol, host, pathname } = new URL(url);
    if (`${protocol}//${host}` !== ORIGIN) return undefined;
    path = decodeURIComponent(pathname);
  } catch {
    return undefined;
  }
  if (path.includes('\0')) return undefined;
  const file = join(root, path === '/' ? 'index.html' : path);
  const inside = relative(root, file);
  return inside === '' ||
    inside.split(/[\\/]/)[0] === '..' ||
    isAbsolute(inside)
    ? undefined
    : file;
}

/** Whether `url` is a page of the app. */
export function isOwn(url: string): boolean {
  try {
    const { protocol, host } = new URL(url);
    return `${protocol}//${host}` === ORIGIN;
  } catch {
    return false;
  }
}

/** Whether a link may be opened in the user's browser. */
export function isWebLink(url: string): boolean {
  try {
    return new URL(url).protocol === 'https:';
  } catch {
    return false;
  }
}
