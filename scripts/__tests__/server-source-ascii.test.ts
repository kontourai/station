import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import * as esbuild from 'esbuild';
import { describe, expect, it } from 'vitest';

// `npm run build:server` refuses a bundle holding one non-ASCII byte, and
// esbuild keeps characters inside regular expression literals and raw template
// text verbatim. Typecheck, lint and the unit suites never run esbuild, so a
// literal zero-width character in a regex passed every gate and broke only the
// build (station#5774). This runs the same transform over the server's own
// sources and applies the guard's rule (no byte above 0x7f), so the failure
// shows up in the focused run.

const ROOT = join(import.meta.dirname, '..', '..');
const SOURCE_ROOTS = ['src-server', 'packages/contracts/src'];
const NON_ASCII = /[\u0080-\uffff]/;
const SKIPPED = /(^|\/)(__tests__|__test-utils__|__fixtures__|generated)\//;

function sourceFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules') continue;
      files.push(...sourceFiles(path));
    } else if (
      /\.ts$/.test(entry.name) &&
      !/\.(test|d)\.ts$/.test(entry.name)
    ) {
      files.push(path);
    }
  }
  return files;
}

describe('server sources keep the bundle ASCII', () => {
  it('leaves no non-ASCII byte after the build transform', async () => {
    const offenders: string[] = [];
    for (const root of SOURCE_ROOTS) {
      for (const file of sourceFiles(join(ROOT, root))) {
        const rel = relative(ROOT, file).replaceAll('\\', '/');
        if (SKIPPED.test(rel)) continue;
        const source = readFileSync(file, 'utf8');
        // Most files are plain ASCII: only the rest can need the transform.
        if (!NON_ASCII.test(source)) continue;
        const { code } = await esbuild.transform(source, {
          loader: 'ts',
          format: 'esm',
          target: 'node24',
          minify: true,
        });
        if (NON_ASCII.test(code)) offenders.push(rel);
      }
    }
    expect(offenders, 'write these characters as \\u escapes').toEqual([]);
  });

  it('refuses the regex literal that broke the build', async () => {
    const { code } = await esbuild.transform(
      'export const bad = /[\u200B-\u200F]/u;',
      {
        loader: 'ts',
        format: 'esm',
        target: 'node24',
        minify: true,
      },
    );
    expect(NON_ASCII.test(code)).toBe(true);
    const escaped = await esbuild.transform(
      'export const ok = /[\\u200B-\\u200F]/u;',
      { loader: 'ts', format: 'esm', target: 'node24', minify: true },
    );
    expect(NON_ASCII.test(escaped.code)).toBe(false);
  });
});
