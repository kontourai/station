import ts from 'typescript-api';
import { expect, test, vi } from 'vitest';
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
  const parseSpy = vi.spyOn(ts, 'createSourceFile');
  try {
    expect(
      countAnchoredMenuDebt(
        'Clean.tsx',
        'export const Clean = () => <div>Hello</div>;\n',
      ),
    ).toEqual({ portals: 0, escape: 0 });
    expect(parseSpy).not.toHaveBeenCalled();
  } finally {
    parseSpy.mockRestore();
  }

  expect(
    countAnchoredMenuDebt(
      'Escaped.tsx',
      "export function onKey(e: KeyboardEvent) { if (e.key === '\\x45scape') close(); }\n",
    ),
  ).toEqual({ portals: 0, escape: 1 });
});
