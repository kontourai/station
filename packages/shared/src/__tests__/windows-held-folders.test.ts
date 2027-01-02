import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { trackTempDirs } from '../../../../src-server/__test-utils__/temp-dirs.js';
import { withWindowsPlainAncestors } from '../windows-file-security.js';

const makeTempDir = trackTempDirs();

describe.runIf(process.platform === 'win32')('a held folder on Windows', () => {
  const folders = () => {
    const root = join(makeTempDir('station-held-folder-'), 'root');
    const held = join(root, 'above', 'held');
    mkdirSync(held, { recursive: true });
    writeFileSync(join(held, 'file.txt'), 'inside');
    return { root, above: join(root, 'above'), held };
  };

  test.each(['held', 'above', 'root'] as const)(
    'stays in place while it is used, and can be renamed afterwards (%s)',
    async (name) => {
      const folder = folders();
      const away = `${folder[name]}-away`;
      await withWindowsPlainAncestors(
        join(folder.held, 'file.txt'),
        async () => {
          expect(() => renameSync(folder[name], away)).toThrow(
            /E(PERM|BUSY|ACCES)\b/,
          );
        },
      );
      renameSync(folder[name], away);
      expect(existsSync(away)).toBe(true);
    },
  );

  test('leaves the files in it to everybody, also to a second holder', async () => {
    const { held } = folders();
    const file = join(held, 'file.txt');
    await withWindowsPlainAncestors(file, () =>
      withWindowsPlainAncestors(file, async () => {
        writeFileSync(join(held, 'new.txt'), 'new');
        renameSync(join(held, 'new.txt'), join(held, 'file.txt'));
      }),
    );
    expect(readFileSync(file, 'utf8')).toBe('new');
  });

  test('is refused behind a junction', async () => {
    const { root, held } = folders();
    symlinkSync(held, join(root, 'link'), 'junction');
    await expect(
      withWindowsPlainAncestors(
        join(root, 'link', 'file.txt'),
        async () => 'used',
      ),
    ).rejects.toThrow('reparse');
  });
});
