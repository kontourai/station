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
const fixture = `
  import { createRoot } from 'react-dom/client';
  import { NewChatAction } from './src-ui/src/components/NewChatAction';
  import './src-ui/src/components/chat-dock/MobileInboxPanel.css';

  const rows = Array.from({ length: 8 }, (_, index) => 'Chat ' + (index + 1));
  createRoot(document.getElementById('root')).render(
    <div style={{ position: 'fixed', insetInline: 0, bottom: 0, height: '380px', display: 'flex' }}>
      <section className="mobile-inbox" aria-label="Chats">
        <div className="mobile-inbox__list">
          {rows.map((title) => (
            <button key={title} type="button" style={{ minHeight: '44px', width: '100%' }}>
              {title}
            </button>
          ))}
          <button type="button" className="disclosure-toggle" aria-expanded="false" style={{ minHeight: '44px', width: '100%' }}>
            Working · 2
          </button>
        </div>
        <NewChatAction className="mobile-inbox__new-chat" onClick={() => {}} />
      </section>
    </div>
  );
`;

test('a phone Inbox list ends above New chat, so no row is pressed through it', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(fixture, [], {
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
      const listBottom = (await list.boundingBox())!;
      const action = (await newChat.boundingBox())!;
      expect(listBottom.y + listBottom.height).toBeLessThanOrEqual(action.y);
    }
    // Scrolled to the end, the last toggle is whole and pressable.
    const toggle = page.getByRole('button', { name: 'Working · 2' });
    await expect(toggle.isVisible()).resolves.toBe(true);
    const toggleBox = (await toggle.boundingBox())!;
    const listBox = (await list.boundingBox())!;
    expect(toggleBox.y + toggleBox.height).toBeLessThanOrEqual(
      listBox.y + listBox.height,
    );
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 60_000);
