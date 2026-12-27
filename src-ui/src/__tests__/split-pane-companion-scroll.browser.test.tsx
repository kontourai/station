import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

// A chat in the box that also holds its details: messages that scroll, a
// message box under them. The text for screen readers in each message is
// placed absolutely, which makes the outer box taller inside than it looks.
const fixture = `
  import { createRoot } from 'react-dom/client';
  import { SplitPaneCompanion } from './src-ui/src/components/SplitPaneCompanion';

  createRoot(document.getElementById('root')).render(
    <div style={{ display: 'flex', flexDirection: 'column', height: '100vh' }}>
      <SplitPaneCompanion inspection={{ containerFit: true }}>
        <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0 }}>
          <div data-testid="messages" style={{ flex: 1, minHeight: 0, overflow: 'auto' }}>
            {Array.from({ length: 30 }, (_, index) => (
              <p key={index} data-message={index} style={{ height: 90, margin: 0 }}>
                Message {index}
                <span className="sr-only">Sent at noon</span>
              </p>
            ))}
          </div>
          <textarea aria-label="Message" style={{ height: 54, flex: 'none' }} />
        </div>
      </SplitPaneCompanion>
    </div>,
  );
`;

test('a jump to the last message moves the messages, not the chat around them', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(fixture, [], {
    viewport: { width: 390, height: 844 },
  });
  try {
    const base = await page.addStyleTag({
      content: resolveCssImports(resolve('src-ui/src/index.css')),
    });
    await base.evaluate((style) => document.head.prepend(style));
    await page.addStyleTag({ content: 'body { margin: 0 }' });
    const bottom = () =>
      page
        .getByRole('textbox', { name: 'Message' })
        .evaluate((box) => box.getBoundingClientRect().bottom);
    expect(await bottom()).toBe(844);
    await page
      .locator('[data-message="29"]')
      .evaluate((last) => last.scrollIntoView({ block: 'center' }));
    expect(
      await page
        .getByTestId('messages')
        .evaluate((messages) => messages.scrollTop),
    ).toBeGreaterThan(0);
    expect(await bottom()).toBe(844);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 60_000);
