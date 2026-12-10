import { expect as expectPage } from '@playwright/test';
import { expect, test } from 'vitest';
import { scrollBrowserFixture } from './scroll-browser-fixture';
import { appCss, shellStubs } from './transcript-turn-rail-fixture';

test('selecting an answer menu item opens its dialog and returns focus on close', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(
    `
    import { createRoot } from 'react-dom/client';
    import TurnActionsMenu from './src-ui/src/components/chat/TurnActionsMenu';

    createRoot(document.getElementById('root')).render(
      <TurnActionsMenu reasoning={{ content: 'Compare both options.' }} />,
    );
    `,
    [shellStubs],
    { viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' },
  );
  try {
    await page.addStyleTag({ content: appCss() });
    const trigger = page.getByRole('button', {
      name: 'More answer actions',
      exact: true,
    });
    await trigger.click();
    await page
      .getByRole('menuitem', { name: 'Reasoning (3 words)', exact: true })
      .click();
    const dialog = page.getByRole('dialog', { name: 'Reasoning', exact: true });
    await expectPage(dialog).toBeVisible({ timeout: 2500 });
    await expectPage(dialog.getByText('Compare both options.')).toBeVisible();
    await dialog.getByRole('button', { name: 'Close reasoning' }).click();
    await expectPage(trigger).toBeFocused();
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});
