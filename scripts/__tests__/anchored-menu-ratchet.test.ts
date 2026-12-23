import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, test } from 'vitest';
import { countAnchoredMenuDebt } from '../anchored-menu-ratchet.mjs';

test('counts a local portal even when the import is renamed', () => {
  expect(
    countAnchoredMenuDebt(
      'Feature.tsx',
      `
    import { createPortal as mountPopup } from 'react-dom';
    export const popup = mountPopup(<div />, document.body);
    export const another = ReactDOM.createPortal(<div />, document.body);
  `,
    ),
  ).toEqual({ portals: 2, escape: 0 });
});

test('counts comparisons and switch cases that handle Escape directly', () => {
  expect(
    countAnchoredMenuDebt(
      'Feature.tsx',
      `
    function closeOnEscape(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      if ('Escape' === event.code) close();
      switch (event.key) {
        case 'Escape':
          close();
      }
    }
  `,
    ),
  ).toEqual({ portals: 0, escape: 3 });
});

test('allows shared primitives, prose, and comparisons unrelated to key events', () => {
  expect(
    countAnchoredMenuDebt(
      'Feature.tsx',
      `
    // createPortal(<div />, document.body)
    export const shortcut = <kbd>Escape</kbd>;
    export const popup = <AnchoredMenu onClose={close} />;
    const title = 'Escape';
    if (title === 'Escape') explain();
  `,
    ),
  ).toEqual({ portals: 0, escape: 0 });
});

test('skips TypeScript AST parsing when neither createPortal nor Escape appears, while still catching escaped Escape literals', () => {
  const probe = `
    import { registerHooks } from 'node:module';
    registerHooks({
      load(url, context, next) {
        const result = next(url, context);
        if (url.endsWith('/scripts/anchored-menu-ratchet.mjs')) {
          return {
            ...result,
            source: String(result.source).replace(
              "import ts from 'typescript-api';",
              "import rawTs from 'typescript-api'; const ts = { ...rawTs, createSourceFile(...a) { throw new Error('AST_PARSE_INVOKED'); } };",
            ),
          };
        }
        return result;
      },
    });
    const { countAnchoredMenuDebt } = await import(process.argv[1]);
    const clean = countAnchoredMenuDebt('Clean.tsx', 'export const Clean = () => <div>Hello</div>;\\n');
    console.log(JSON.stringify(clean));
  `;
  const result = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      probe,
      pathToFileURL(resolve('scripts/anchored-menu-ratchet.mjs')).href,
    ],
    { encoding: 'utf8', timeout: 30_000, windowsHide: true },
  );
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual({ portals: 0, escape: 0 });

  expect(
    countAnchoredMenuDebt(
      'Escaped.tsx',
      "export function onKey(e: KeyboardEvent) { if (e.key === '\\x45scape') close(); }\n",
    ),
  ).toEqual({ portals: 0, escape: 1 });
});

test.each([
  ['an identity escape', 'if (e.key === "Esc\\ape") close();'],
  ['a line continuation', 'if (e.key === "Esc\\\nape") close();'],
])('counts Escape spelled with %s', (_name, source) => {
  expect(countAnchoredMenuDebt('Feature.tsx', source)).toEqual({
    portals: 0,
    escape: 1,
  });
});
