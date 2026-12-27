import { join, resolve } from 'node:path';
import { describe, expect, test } from 'vitest';
import { isOwn, isWebLink, pageFile } from './pages.js';

const ROOT = resolve('/app/web');

describe('데스크톱: 화면 파일', () => {
  test.each([
    ['app://erdbook/', 'index.html'],
    ['app://erdbook/?x=1#/m/.', 'index.html'],
    ['app://erdbook/assets/index-a1.js', 'assets/index-a1.js'],
    ['app://erdbook/a%20b..js', 'a b..js'],
    // The URL itself drops these.
    ['app://erdbook/../../etc/passwd', 'etc/passwd'],
  ])('%s', (url, file) => {
    expect(pageFile(ROOT, url)).toBe(join(ROOT, file));
  });

  test.each([
    'app://erdbook/%2e%2e%2f%2e%2e%2fetc%2fpasswd',
    'app://erdbook/..%2fweb2/x',
    'app://erdbook/%00',
    'app://erdbook/%zz',
    'app://other/index.html',
    'https://erdbook/index.html',
    'nothing',
  ])('%s is refused', (url) => {
    expect(pageFile(ROOT, url)).toBeUndefined();
  });

  test('the origin of a page, and a link for the browser', () => {
    expect(isOwn('app://erdbook/#/m/.')).toBe(true);
    expect(isOwn('app://erdbook')).toBe(true);
    expect(isOwn('app://erdbook.example/')).toBe(false);
    expect(isOwn('')).toBe(false);
    expect(isWebLink('https://example.com')).toBe(true);
    expect(isWebLink('file:///C:/x.exe')).toBe(false);
    expect(isWebLink('ms-settings:')).toBe(false);
  });
});
