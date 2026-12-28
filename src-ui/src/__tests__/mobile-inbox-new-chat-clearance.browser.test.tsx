import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import {
  HIT_TARGET_AUDIT,
  type HitTargetAudit,
} from '../../../tests/helpers/hit-target-audit';
import { scrollBrowserFixture } from './scroll-browser-fixture';

// A phone Inbox in a half-height dock, longer than its room: the real New
// chat action and the panel's stylesheet over a list of 44px rows that ends
// with a folded section's toggle, the shape of the Project dock's Chats list.
const fixture = (chats: number) => `
  import { createRoot } from 'react-dom/client';
  import { NewChatAction } from './src-ui/src/components/NewChatAction';
  import './src-ui/src/components/chat-dock/MobileInboxPanel.css';

  window.pressed = [];
  const rows = Array.from({ length: ${chats} }, (_, index) => 'Chat ' + (index + 1));
  createRoot(document.getElementById('root')).render(
    <div style={{ position: 'fixed', insetInline: 0, bottom: 0, height: '380px', display: 'flex' }}>
      <section className="mobile-inbox" aria-label="Chats">
        <div className="mobile-inbox__list">
          {rows.map((title) => (
            <button key={title} type="button" onClick={() => window.pressed.push(title)} style={{ minHeight: '44px', width: '100%' }}>
              {title}
            </button>
          ))}
          <button type="button" className="disclosure-toggle" aria-expanded="false" style={{ minHeight: '44px', width: '100%' }}>
            Working · 2
          </button>
        </div>
        <NewChatAction className="mobile-inbox__new-chat" onClick={() => window.pressed.push('New chat')} />
      </section>
    </div>
  );
`;

test('a phone Inbox list runs under New chat: only the button covers a row, and every row comes clear of it', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(fixture(8), [], {
    hasTouch: true,
    isMobile: true,
  });
  try {
    const base = await page.addStyleTag({
      content: resolveCssImports(resolve('src-ui/src/index.css')),
    });
    await base.evaluate((style) => document.head.prepend(style));
    const newChat = page.getByRole('button', { name: 'New chat' });
    await newChat.waitFor();
    const list = page.locator('.mobile-inbox__list');
    for (const position of ['top', 'bottom'] as const) {
      await list.evaluate((element, where) => {
        element.scrollTop = where === 'top' ? 0 : element.scrollHeight;
      }, position);
      // The Gallery's overlap rule, at either end of the list.
      const audit = (await page.evaluate(HIT_TARGET_AUDIT)) as HitTargetAudit;
      expect(
        audit.overlapPairs
          .filter((pair) => pair.checkable && !pair.layered)
          .map((pair) => `${pair.firstAnchor} / ${pair.secondAnchor}`),
      ).toEqual([]);
    }

    // The list reaches the bottom of the panel: no strip beside the button.
    const panel = (await page.getByLabel('Chats').boundingBox())!;
    const listBox = (await list.boundingBox())!;
    expect(Math.round(listBox.y + listBox.height)).toBe(
      Math.round(panel.y + panel.height),
    );

    // At the top, a row lies level with the button. A press beside the button
    // reaches that row, and a press on the button never does.
    await list.evaluate((element) => {
      element.scrollTop = 0;
    });
    const action = (await newChat.boundingBox())!;
    const level = action.y + action.height / 2;
    await page.touchscreen.tap(action.x - 12, level);
    await page.touchscreen.tap(action.x + action.width / 2, level);
    const pressed = await page.evaluate(
      () => (window as unknown as { pressed: string[] }).pressed,
    );
    expect(pressed).toHaveLength(2);
    expect(pressed[0]).toMatch(/^Chat \d$/);
    expect(pressed[1]).toBe('New chat');

    // Scrolled to the end, the last toggle is whole and above the button.
    await list.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    const toggle = page.getByRole('button', { name: 'Working · 2' });
    await expect(toggle.isVisible()).resolves.toBe(true);
    const toggleBox = (await toggle.boundingBox())!;
    expect(toggleBox.y + toggleBox.height).toBeLessThanOrEqual(action.y);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 60_000);

// Every row fits in the panel, so only the room kept at the list's end lets
// the last one come out from under the button.
test('a short phone Inbox list, whose last row only just reaches New chat, still brings it clear', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(fixture(7), [], {
    hasTouch: true,
    isMobile: true,
  });
  try {
    const base = await page.addStyleTag({
      content: resolveCssImports(resolve('src-ui/src/index.css')),
    });
    await base.evaluate((style) => document.head.prepend(style));
    const newChat = page.getByRole('button', { name: 'New chat' });
    await newChat.waitFor();
    const last = page.getByRole('button', { name: 'Working · 2' });
    const bottom = async () => {
      const box = (await last.boundingBox())!;
      return box.y + box.height;
    };
    const action = (await newChat.boundingBox())!;
    const panel = (await page.getByLabel('Chats').boundingBox())!;
    expect(await bottom()).toBeGreaterThan(action.y);
    expect(await bottom()).toBeLessThan(panel.y + panel.height);
    const audit = (await page.evaluate(HIT_TARGET_AUDIT)) as HitTargetAudit;
    expect(
      audit.overlapPairs.map(({ second, layeredBy }) => [second, layeredBy]),
    ).toContainEqual(['New chat', 'floating']);
    await page.locator('.mobile-inbox__list').evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    expect(await bottom()).toBeLessThanOrEqual(action.y);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 60_000);
