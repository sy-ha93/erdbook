// Writes `dist/THIRD-PARTY.txt`: the licences of what the built web app holds.
// Electron's and Chromium's own are put in the package by electron-builder.
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';

const root = join(import.meta.dirname, '../..');
const listed = JSON.parse(
  execFileSync(
    'pnpm',
    ['--filter', '@erdbook/web', 'licenses', 'list', '--prod', '--json'],
    { cwd: root, encoding: 'utf8', shell: process.platform === 'win32' },
  ),
);
const packages = Object.values(listed)
  .flat()
  .filter(({ name }) => !name.startsWith('@erdbook/'))
  .sort((a, b) => (a.name < b.name ? -1 : 1));
const pieces = packages.map(({ name, versions, license, homepage, paths }) => {
  const texts = readdirSync(paths[0])
    .filter((file) => /^(licen[cs]e|copying|notice)/i.test(file))
    .map((file) => readFileSync(join(paths[0], file), 'utf8').trim());
  return [
    `${name} ${versions.join(', ')} (${license})`,
    ...(homepage ? [homepage] : []),
    '',
    ...(texts.length > 0 ? texts : ['(The package holds no licence text.)']),
  ].join('\n');
});
writeFileSync(
  join(import.meta.dirname, 'dist/THIRD-PARTY.txt'),
  pieces.join(`\n\n${'-'.repeat(72)}\n\n`) + '\n',
);
process.stdout.write(`THIRD-PARTY.txt: ${packages.length} packages\n`);
