import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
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
            <button key={title} onClick={() => document.title = title} type="button" style={{ minHeight: '44px', width: '100%' }}>
              {title}
            </button>
          ))}
          <button type="button" className="disclosure-toggle" aria-expanded="false" style={{ minHeight: '44px', width: '100%' }}>
            Working · 2
          </button>
        </div>
        <NewChatAction className="mobile-inbox__new-chat" onClick={() => document.title = "New chat"} />
      </section>
    </div>
  );
`;

test('New chat floats over scrolling rows and clears the last control', async () => {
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
    await page
      .locator('html')
      .evaluate((el) => el.style.setProperty('--safe-bottom', '32px'));
    const action = (await newChat.boundingBox())!;
    const listBox = (await list.boundingBox())!;
    expect(listBox.y + listBox.height).toBeGreaterThan(
      action.y + action.height + 32,
    );
    const y = action.y + action.height / 2;
    const row = await page.evaluate(
      (y) => document.elementFromPoint(32, y)?.textContent,
      y,
    );
    expect(row).toMatch(/^Chat \d+$/);
    await page.touchscreen.tap(32, y);
    expect(await page.title()).toBe(row);
    await newChat.tap();
    expect(await page.title()).toBe('New chat');
    await list.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    // The primary button scales during the press. Compare its resting bounds.
    await expect.poll(() => newChat.boundingBox()).toEqual(action);
    const toggle = page.getByRole('button', { name: 'Working · 2' });
    const toggleBox = (await toggle.boundingBox())!;
    expect(toggleBox.y + toggleBox.height).toBeLessThan(action.y);
    await toggle.tap();
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 60_000);
