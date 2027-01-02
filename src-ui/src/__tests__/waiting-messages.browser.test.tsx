import { resolve } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

// The list of waiting messages as the message box opens it: a gone model to
// replace, and while a turn runs, "Steer" beside each message's own menu.
const fixture = `
  import { createRoot } from 'react-dom/client';
  import { useState } from 'react';
  import { QueuedMessages } from './src-ui/src/components/chat/QueuedMessages';
  import { ActiveChatsProvider } from './src-ui/src/contexts/ActiveChatsContext';
  import { NavigationProvider } from './src-ui/src/contexts/NavigationContext';
  import './src-ui/src/components/control-surfaces.css';

  const entry = (key, patch) => ({
    conversationId: 'chat', clientTurnId: key, kind: 'follow-up', ownedByCaller: true,
    state: 'queued', message: 'If high water moves past seven, please keep the first sailing as it is and tell me which bookings that touches.',
    createdAt: '2026-12-23T08:00:00.000Z', updatedAt: '2026-12-23T08:00:00.000Z', ...patch,
  });
  const gone = 'harbour-large-with-a-rather-long-name-q4:latest';
  const noop = () => {};
  function App() {
    const [toolbar, setToolbar] = useState(null);
    return (
      <div className="chat-input" style={{ position: 'fixed', inset: 'auto 0 0', padding: 8 }}>
        <div ref={setToolbar} style={{ display: 'flex', justifyContent: 'flex-end' }} />
        <QueuedMessages
          sessionId="chat" messages={[]} nextFirst queueToolbar={toolbar} canSteer
          held={{
            entries: [entry('a', { position: 1, ...(window.held ? { model: gone, heldModel: gone } : {}) }), entry('b', { position: 2 })],
            unavailable: false, removing: false, removalError: false, onRemove: noop, onRetry: noop,
            onChooseModel: noop, onEdit: noop, onMove: noop, ...(window.held ? {} : { onSteer: noop }),
            models: [
              { id: 'harbour-large-with-a-rather-long-name-q6:latest', name: 'harbour-large-with-a-rather-long-name-q6:latest' },
              ...Array.from({ length: 12 }, (_, index) => ({ id: 'model-' + index, name: 'Model ' + index })),
            ],
          }}
        />
      </div>
    );
  }
  window.start = (held) => { window.held = held; createRoot(document.getElementById('root')).render(<NavigationProvider><ActiveChatsProvider><App /></ActiveChatsProvider></NavigationProvider>); };
`;

async function opened(width: number, held: boolean, touch: boolean) {
  const view = await scrollBrowserFixture(fixture, [], {
    viewport: { width, height: 700 },
    hasTouch: touch,
    isMobile: touch,
  });
  const base = await view.page.addStyleTag({
    content: resolveCssImports(resolve('src-ui/src/index.css')),
  });
  await base.evaluate((style) => document.head.prepend(style));
  await view.page.evaluate(
    (value) =>
      (window as unknown as { start(held: boolean): void }).start(value),
    held,
  );
  await view.page.getByRole('button', { name: 'Waiting · 2' }).click();
  await view.page.getByRole('dialog', { name: 'Waiting messages' }).waitFor();
  return view;
}

/** The boxes as drawn: a button's frame can be larger than its target. */
const drawn = (page: Page, selector: string) =>
  page.locator(selector).evaluateAll((elements) =>
    elements.map((element) => {
      const box = element.getBoundingClientRect();
      const frame = getComputedStyle(element, '::before');
      const width = Math.max(box.width, Number.parseFloat(frame.width) || 0);
      const middle = box.left + box.width / 2;
      return {
        left: middle - width / 2,
        right: middle + width / 2,
        targetSize: Math.min(box.width, box.height),
      };
    }),
  );

test.each([
  [1440, false],
  [390, true],
  [320, true],
])(
  'at %i a message’s own menu and "Steer" stand side by side',
  async (width, touch) => {
    const { browser, page, errors } = await opened(width, false, touch);
    try {
      const menus = await drawn(page, '.queue-more');
      const steers = await drawn(page, '.queued-message__steer');
      expect(menus).toHaveLength(2);
      expect(steers).toHaveLength(2);
      for (const [index, menu] of menus.entries())
        expect(menu.right).toBeLessThanOrEqual(steers[index]!.left);
      if (touch)
        for (const button of [...menus, ...steers])
          expect(button.targetSize).toBeGreaterThanOrEqual(44);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
  60_000,
);

test.each([
  [1440, false],
  [390, true],
  [320, true],
])(
  'at %i every model can be reached and chosen, long names included',
  async (width, touch) => {
    const { browser, page, errors } = await opened(width, true, touch);
    try {
      const dialog = page.getByRole('dialog', { name: 'Waiting messages' });
      const answer = dialog.getByRole('button', { name: 'Use for all 2' });
      const messages = dialog.locator('.queued-messages__list');
      // Thirteen models scroll in their own list; the answer and the messages
      // stay in sight below them.
      await expect.poll(() => answer.isVisible()).toBe(true);
      const view = page.viewportSize()!;
      for (const part of [answer, messages]) {
        const box = (await part.boundingBox())!;
        expect(box.y + 40).toBeLessThanOrEqual(view.height);
      }
      const last = dialog.getByRole('radio', { name: 'Model 11' });
      await last.click();
      expect(await last.isChecked()).toBe(true);
      const offers = await dialog
        .locator('.held-model__offers label')
        .evaluateAll((labels) =>
          labels.map((label) => ({
            height: label.getBoundingClientRect().height,
            spills: label.scrollWidth > label.clientWidth,
          })),
        );
      expect(offers.some(({ spills }) => spills)).toBe(false);
      if (touch)
        for (const { height } of offers)
          expect(height).toBeGreaterThanOrEqual(44);
      expect(
        await dialog.evaluate(
          (element) => element.scrollWidth <= element.clientWidth,
        ),
      ).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
  60_000,
);
