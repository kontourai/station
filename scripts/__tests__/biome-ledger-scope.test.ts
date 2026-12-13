import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, test } from 'vitest';
import { trackTempDirs } from '../../src-server/__test-utils__/temp-dirs.js';
import { biomeCommand } from '../lib/biome-cli.mjs';

/**
 * #5819: a changed-file Biome run flagged the generated review-ledger notes.
 * A note's canonical bytes are hashed, so reformatting one breaks its record,
 * and Biome must never be asked to. The repository's own `biome.json` is
 * copied into a scratch repository next to a note whose layout Biome would
 * rewrite, and next to a source file with the same layout as the control: the
 * control is flagged, the note is not even read.
 */
const makeTempDir = trackTempDirs();
const REPO_BIOME_CONFIG = resolve(import.meta.dirname, '../../biome.json');

// Valid JSON in a layout the formatter rewrites.
const UNFORMATTED =
  '{"revision":"abc","notes":[{"path":"a.md",\n"note":"x"}]}\n';

function checkInScratch(file: string) {
  const root = makeTempDir('station-biome-ledger-');
  const run = (command: string, args: string[]) =>
    spawnSync(command, args, {
      cwd: root,
      encoding: 'utf8',
      windowsHide: true,
      env: biomeCommand().env,
    });
  expect(run('git', ['init', '-q']).status).toBe(0);
  copyFileSync(REPO_BIOME_CONFIG, join(root, 'biome.json'));
  const path = join(root, file);
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, UNFORMATTED);
  const { binary } = biomeCommand();
  return run(binary, ['check', '--no-errors-on-unmatched', file]);
}

describe('Biome and the review ledger', () => {
  test('the control: an unformatted JSON source file is flagged', () => {
    const result = checkInScratch('config/example.json');
    expect(`${result.stdout}${result.stderr}`).toContain(
      'Formatter would have printed',
    );
    expect(result.status).not.toBe(0);
  });

  test.each([
    'docs/learn/review-ledger/notes/20261206T043934.322Z-e09d90b1ae14.json',
    'docs/learn/review-ledger/records/docs/user/example.md.json',
    'docs/learn/review-ledger/ledger.json',
  ])('a ledger file is never read, so never reformatted: %s', (file) => {
    const result = checkInScratch(file);
    const output = `${result.stdout}${result.stderr}`;
    expect(output).not.toContain('Formatter would have printed');
    expect(output).toContain('Checked 0 files');
    expect(result.status).toBe(0);
  });
});
