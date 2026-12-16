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
