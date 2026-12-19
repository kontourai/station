// @vitest-environment jsdom

import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, test } from 'vitest';
import { Keycap } from '../Keycap';

/**
 * #5899: one keycap across the app. The component renders the one rule, and
 * the scans below keep surfaces from drawing their own: no raw `<kbd>`
 * outside `Keycap`, and no stylesheet rule on a keycap that changes its
 * height (type, line, padding or border).
 */

const SRC_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const KEYCAP_CSS = join('components', 'Keycap.css');

/**
 * Surfaces still drawing a raw `<kbd>` because an open pull request is
 * reworking them. Each moves to `Keycap` when it lands; the list only
 * shrinks. Their `.command-palette__key` is the canonical rule's alias.
 */
const PENDING_RAW_KBD = new Set(
  [
    'components/CommandPalette.tsx',
    'components/search/GlobalFind.tsx',
    'components/chat-dock/ChatWorkspaceLists.tsx',
    'components/project-sidebar/QuietSidebar.tsx',
    'components/notifications/NotificationContainer.tsx',
  ].map((path) => path.split('/').join(sep)),
);

const HEIGHT_PROPERTIES =
  /^(?:height|min-height|max-height|line-height|font|font-size|box-sizing|padding(?:-(?:top|bottom|block(?:-start|-end)?))?|border(?:-(?:width|top|bottom|block(?:-start|-end)?)(?:-width)?)?)$/;

function sources(extension: string): string[] {
  const found: string[] = [];
  const walk = (directory: string) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== '__tests__' && entry.name !== 'node_modules')
          walk(path);
      } else if (
        entry.name.endsWith(extension) &&
        !/\.(?:test|spec|stories)\.[jt]sx?$/.test(entry.name)
      ) {
        found.push(relative(SRC_ROOT, path));
      }
    }
  };
  walk(SRC_ROOT);
  return found;
}

/** Innermost `selector { declarations }` blocks, comments removed. */
function cssRules(css: string) {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '');
  return [...text.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(
    ([, selector, body]) => ({
      selectors: selector
        .trim()
        .split(',')
        .map((part) => part.trim()),
      properties: body
        .split(';')
        .map((declaration) => declaration.split(':')[0]?.trim() ?? '')
        .filter(Boolean),
    }),
  );
}

/** The compound a selector styles: its last one. */
const subject = (selector: string) =>
  selector.split(/\s*[\s>+~]\s*/).at(-1) ?? '';

afterEach(cleanup);

describe('Keycap', () => {
  test('renders a kbd with the shared rule and keeps a placement class', () => {
    const { container } = render(
      <>
        <Keycap>⌘K</Keycap>
        <Keycap className="toolbar-chord">Esc</Keycap>
      </>,
    );
    const [plain, placed] = Array.from(container.querySelectorAll('kbd'));
    expect(plain?.className).toBe('keycap');
    expect(plain?.textContent).toBe('⌘K');
    expect(placed?.className).toBe('keycap toolbar-chord');
  });

  test('no surface draws a raw kbd outside Keycap', () => {
    const raw = sources('.tsx').filter(
      (path) =>
        path !== join('components', 'Keycap.tsx') &&
        !PENDING_RAW_KBD.has(path) &&
        /<kbd[\s>]/.test(readFileSync(join(SRC_ROOT, path), 'utf8')),
    );
    expect(raw, 'Render <Keycap> instead of <kbd>').toEqual([]);
  });

  test('the pending list names only files that still draw a raw kbd', () => {
    for (const path of PENDING_RAW_KBD) {
      expect(
        readFileSync(join(SRC_ROOT, path), 'utf8'),
        `${path} no longer draws <kbd>; remove it from PENDING_RAW_KBD`,
      ).toMatch(/<kbd[\s>]/);
    }
  });

  test('no stylesheet changes a keycap’s height', () => {
    // Classes surfaces pass to Keycap for placement.
    const placementClasses = new Set(
      sources('.tsx').flatMap((path) =>
        [
          ...readFileSync(join(SRC_ROOT, path), 'utf8').matchAll(
            /<Keycap\s+className="([^"]+)"/g,
          ),
        ].flatMap(([, names]) => names.split(/\s+/)),
      ),
    );
    expect(placementClasses.size).toBeGreaterThan(0);
    const keycapSubject = (compound: string) =>
      /^kbd\b|[^\w-]kbd\b/.test(compound) ||
      /\.(?:keycap|command-palette__key)(?![\w-])/.test(compound) ||
      [...placementClasses].some((name) =>
        new RegExp(`\\.${name}(?![\\w-])`).test(compound),
      );
    const overrides = sources('.css')
      .filter((path) => path !== KEYCAP_CSS)
      .flatMap((path) =>
        cssRules(readFileSync(join(SRC_ROOT, path), 'utf8')).flatMap((rule) =>
          rule.selectors.some((selector) => keycapSubject(subject(selector)))
            ? rule.properties
                .filter((property) => HEIGHT_PROPERTIES.test(property))
                .map(
                  (property) =>
                    `${path}: ${rule.selectors.join(', ')} { ${property} }`,
                )
            : [],
        ),
      );
    expect(overrides).toEqual([]);
  });
});
