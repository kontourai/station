import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { waitForPickerPaint } from './approval-picker-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

// Open the reset dialog first, before any other chat dialog loads its styles.
const fixture = `
import {useState} from 'react';
import {createRoot} from 'react-dom/client';
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {ConversationContextResetDialog} from './src-ui/src/components/chat-dock/ConversationContextResetDialog';

function Chat() {
  const [open, setOpen] = useState(false);
  return <main style={{height:'100dvh'}}>
    <button onClick={() => setOpen(true)}>More</button>
    {open && <ConversationContextResetDialog redesigned
      apiBase={location.origin} conversationId="chat" sessionId="session"
      authority={{namespace:'station', actorId:'operator', isCurrent:() => true}}
      eligibility={{kind:'reserve'}} onStoppedSessionRefreshed={async () => null}
      onReserved={() => {}} onClose={() => setOpen(false)} />}
  </main>;
}
createRoot(document.getElementById('root')).render(
  <QueryClientProvider client={new QueryClient()}><Chat /></QueryClientProvider>
);`;

test.each([
  { width: 1440, height: 900 },
  { width: 320, height: 568 },
])('Start fresh stays over the chat at $width px', async (viewport) => {
  const phone = viewport.width === 320;
  const { browser, page, errors } = await scrollBrowserFixture(fixture, [], {
    viewport,
    isMobile: phone,
    hasTouch: phone,
  });
  try {
    await page.addStyleTag({
      content:
        resolveCssImports(
          resolve(import.meta.dirname, '../components/control-surfaces.css'),
        ) + resolveCssImports(resolve(import.meta.dirname, '../index.css')),
    });
    const more = page.getByRole('button', { name: 'More' });
    const shell = page.locator('main');
    const before = await shell.boundingBox();
    await more.click();
    const dialog = page.getByRole('dialog', { name: 'Start fresh context' });
    await dialog.waitFor();
    await waitForPickerPaint(page);
    const box = await dialog.evaluate((el) =>
      el.getBoundingClientRect().toJSON(),
    );
    expect(box.top, 'dialog must overlay the chat').toBeGreaterThan(0);
    expect(box.bottom, 'dialog must fit above the fold').toBeLessThanOrEqual(
      viewport.height,
    );
    expect(await shell.boundingBox(), 'chat must stay in place').toEqual(
      before,
    );
    expect(
      await dialog.evaluate((el) => el.contains(document.activeElement)),
    ).toBe(true);
    if (phone) {
      expect(box.bottom).toBeCloseTo(viewport.height, 0);
      expect(box.width).toBeCloseTo(viewport.width, 0);
    } else {
      expect(box.left, 'desktop dialog needs side gutters').toBeGreaterThan(0);
      expect(box.left).toBeCloseTo(viewport.width - box.right, 0);
      expect(box.top).toBeCloseTo(viewport.height - box.bottom, 0);
    }
    const fresh = dialog.getByRole('radio', { name: /Start fresh/ });
    await fresh.focus();
    await page.keyboard.press('ArrowUp');
    expect(
      await dialog.getByRole('radio', { name: /Continue/ }).isChecked(),
    ).toBe(true);
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    await page.waitForFunction(
      () => document.activeElement === document.querySelector('main button'),
    );
    expect(await shell.boundingBox()).toEqual(before);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});
