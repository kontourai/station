import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { glob } from 'glob';
import { describe, expect, it } from 'vitest';

/**
 * Chrome stacking is one declared scale (tokens.css `--layer-*`), not a
 * per-surface arms race. When it was, the deferred-capability notice sat at a
 * literal 1200 over the chat dock's 100 (archive#2213), and 45 chrome-scale
 * raw values had accumulated across 20 files (archive#2558).
 *
 * Small values (< 100) are local stacking inside a component and stay free.
 * Chrome-scale values (>= 100) must be tokens — except the checked-in
 * baseline below, which lists surviving raw sites BY OCCURRENCE, not by
 * count: a count ratchet bills whoever gates next, an occurrence list names
 * exactly what changed. Shrink it; never grow it.
 */

const UI_SRC = join(__dirname, '..');
// The SDK ships its own stylesheets into the shell and into plugins; its
// overlays stack on the same scale (its fallbacks keep a host without Station's
// tokens working).
const SDK_SRC = join(__dirname, '../../../packages/sdk/src');

const BASELINE: ReadonlyArray<{ file: string; value: number }> = [];

function chromeScaleRawSites(): Array<{ file: string; value: number }> {
  const roots = [
    { root: UI_SRC, prefix: '' },
    { root: SDK_SRC, prefix: 'sdk:' },
  ];
  const files = roots.flatMap(({ root, prefix }) =>
    glob
      .sync('**/*.css', { cwd: root, nodir: true })
      .map((file) => ({ file: `${prefix}${file}`, path: join(root, file) })),
  );
  const sites: Array<{ file: string; value: number }> = [];
  for (const { file, path } of files) {
    const source = readFileSync(path, 'utf8');
    // Declarations only — comments discussing z-index are prose, not layers.
    const stripped = source.replace(/\/\*[\s\S]*?\*\//g, '');
    for (const match of stripped.matchAll(
      /z-index:\s*(\d+)\s*(?:!important)?\s*;/g,
    )) {
      const value = Number(match[1]);
      if (value >= 100) sites.push({ file, value });
    }
  }
  return sites.sort(
    (a, b) => a.file.localeCompare(b.file) || a.value - b.value,
  );
}

describe('chrome stacking uses the layer tokens', () => {
  it('permits no chrome-scale raw z-index beyond the baseline', () => {
    const expected = [...BASELINE].sort(
      (a, b) => a.file.localeCompare(b.file) || a.value - b.value,
    );
    // toEqual on the full occurrence list: a NEW raw site fails naming its
    // file and value, and a MIGRATED one fails until removed from the
    // baseline — the ratchet moves in one direction only.
    expect(chromeScaleRawSites()).toEqual(expected);
  });

  it('keeps the declared layer order true', () => {
    const tokens = readFileSync(join(UI_SRC, 'tokens.css'), 'utf8');
    const order = [
      'sticky',
      'popover',
      'notice',
      'dock',
      'surface-popover',
      'floating-action',
      'navigation',
      'notification',
      'toolbar-menu',
      'palette',
      'dialog',
      'system',
    ];
    const values = order.map((name) => {
      const match = new RegExp(`--layer-${name}:\\s*(\\d+);`).exec(tokens);
      expect(match, `--layer-${name} must be defined in tokens.css`).not.toBe(
        null,
      );
      return Number(match?.[1]);
    });
    // The scale IS the contract: passive notices below the dock, floating
    // actions below navigation, everything below dialogs, dialogs below the
    // system blocker. A reordering silently rewrites every surface at once.
    for (let i = 1; i < values.length; i++) {
      expect(
        values[i],
        `--layer-${order[i]} must stack above --layer-${order[i - 1]}`,
      ).toBeGreaterThan(values[i - 1]);
    }
  });
});
