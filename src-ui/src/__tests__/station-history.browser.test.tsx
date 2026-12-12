import { expect as browserExpect } from '@playwright/test';
import { expect, test } from 'vitest';
import { scrollBrowserFixture } from './scroll-browser-fixture';

const fixture = `
import { useState, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import { ResponsiveDialogSurface } from './src-ui/src/components/ResponsiveDialogSurface';
import NavigationHistoryControls from './src-ui/src/components/header/NavigationHistoryControls';
import { KeyboardShortcutsProvider } from './src-ui/src/contexts/KeyboardShortcutsContext';
import { navigationStore } from './src-ui/src/contexts/navigation-store';
import { useUnsavedGuard } from './src-ui/src/hooks/useUnsavedGuard';

navigationStore.enterStation('home');
function App() {
  const {pathname, activeChat} = useSyncExternalStore(navigationStore.subscribe, navigationStore.getSnapshot);
  const [draft, setDraft] = useState('');
  const [dialog, setDialog] = useState(false);
  const {DiscardModal} = useUnsavedGuard(pathname === '/settings' && !!draft, () => {
    setDraft('');
    return true;
  });
  return <>
    <NavigationHistoryControls />
    <p role="status" aria-label="Current page">{pathname}</p>
    <output aria-label="Selected chat">{activeChat ?? 'No chat selected'}</output>
    <button onClick={() => navigationStore.setActiveChat('alpha', 'visit')}>Chat Alpha</button>
    <button onClick={() => navigationStore.setActiveChat('beta', 'visit')}>Chat Beta</button>
    <button onClick={() => navigationStore.navigate('/projects')}>Projects</button>
    <a href="#recent">Recent work</a>
    <div id="recent">Recent projects</div>
    <button onClick={() => navigationStore.enterStation('other')}>Switch Station</button>
    <button onClick={() => setDialog(true)}>Open menu</button>
    {pathname === '/settings' &&
      <label>Draft <input value={draft} onChange={event => setDraft(event.target.value)} /></label>}
    {dialog && <ResponsiveDialogSurface ariaLabel="Menu" layer="dialog" onClose={() => setDialog(false)}>
      <button onClick={() => navigationStore.navigate('/settings')}>Open settings</button>
    </ResponsiveDialogSurface>}
    <DiscardModal />
  </>;
}

createRoot(document.getElementById('root')).render(
  <KeyboardShortcutsProvider><App /></KeyboardShortcutsProvider>
);
`;

test('toolbar traverses past the abandoned menu and restores the guarded URL on cancel', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(fixture);
  try {
    const back = page.getByRole('button', { name: 'Go back in Station' });
    const forward = page.getByRole('button', { name: 'Go forward in Station' });
    await browserExpect(back).toBeDisabled();
    await page.getByRole('button', { name: 'Open menu' }).click();
    await page.getByRole('button', { name: 'Open settings' }).click();
    await browserExpect(
      page.getByRole('dialog', { name: 'Menu' }),
    ).toBeHidden();
    await browserExpect(page).toHaveURL(/\/settings$/);

    const draft = page.getByRole('textbox', { name: 'Draft' });
    const guard = page.getByRole('dialog', { name: 'Unsaved Changes' });
    await draft.fill('Keep me');
    await back.click();
    await browserExpect(guard).toBeVisible();
    await browserExpect(page).toHaveURL(/\/settings$/);
    await guard.getByRole('button', { name: 'Cancel' }).click();
    await browserExpect(draft).toHaveValue('Keep me');
    await browserExpect(forward).toBeDisabled();

    await back.click();
    await guard.getByRole('button', { name: 'Discard' }).click();
    await browserExpect(page).toHaveURL('http://station.test/');
    await browserExpect(
      page.getByRole('status', { name: 'Current page' }),
    ).toHaveText('/');
    await browserExpect(back).toBeDisabled();
    await forward.click();
    await browserExpect(page).toHaveURL(/\/settings$/);
    await browserExpect(draft).toHaveValue('');
    await browserExpect(page.getByRole('dialog')).toBeHidden();
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test('chat visits survive reload and branch locally in a legacy WebView', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(
    fixture,
    [],
    {},
    async (page) => {
      await page.addInitScript(() => {
        Object.defineProperty(window, 'navigation', { value: undefined });
      });
    },
  );
  try {
    const back = page.getByRole('button', { name: 'Go back in Station' });
    const forward = page.getByRole('button', { name: 'Go forward in Station' });
    await page.getByRole('button', { name: 'Chat Alpha' }).click();
    await page.getByRole('button', { name: 'Chat Beta' }).click();
    await page.goBack();
    await browserExpect(page).toHaveURL(/chat=alpha$/);
    await browserExpect(forward).toBeEnabled();

    await page.reload();
    await browserExpect(back).toBeEnabled();
    await browserExpect(forward).toBeEnabled();
    await forward.click();
    await browserExpect(page).toHaveURL(/chat=beta$/);
    await browserExpect(page.getByLabel('Selected chat')).toHaveText('beta');
    await back.click();
    await browserExpect(page).toHaveURL(/chat=alpha$/);
    await page.getByRole('button', { name: 'Projects' }).click();
    await browserExpect(page).toHaveURL((url) => url.pathname === '/projects');
    await browserExpect(forward).toBeDisabled();

    await page.getByRole('button', { name: 'Switch Station' }).click();
    await browserExpect(page).toHaveURL('http://station.test/');
    await browserExpect(back).toBeDisabled();
    await browserExpect(forward).toBeDisabled();
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test('desktop Back skips native fragments and still guards the destination', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(fixture);
  try {
    const back = page.getByRole('button', { name: 'Go back in Station' });
    const forward = page.getByRole('button', { name: 'Go forward in Station' });
    await page.getByRole('button', { name: 'Projects' }).click();
    await page.getByRole('link', { name: 'Recent work' }).click();
    await browserExpect(page).toHaveURL(/\/projects#recent$/);
    await back.click({ timeout: 2000 });
    await browserExpect(page).toHaveURL(/\/projects$/);
    await back.click();
    await browserExpect(page).toHaveURL('http://station.test/');
    await forward.click();
    await browserExpect(page).toHaveURL(/\/projects$/);
    await browserExpect(forward).toBeDisabled();
    await page.goForward();
    await browserExpect(page).toHaveURL(/\/projects#recent$/);

    await page.getByRole('button', { name: 'Open menu' }).click();
    await page.getByRole('button', { name: 'Open settings' }).click();
    await browserExpect(page).toHaveURL((url) => url.pathname === '/settings');
    const settingsUrl = page.url();
    await page.getByRole('textbox', { name: 'Draft' }).fill('Keep me');
    await back.click();
    const guard = page.getByRole('dialog', { name: 'Unsaved Changes' });
    await browserExpect(guard).toBeVisible();
    await browserExpect(page).toHaveURL(settingsUrl);
    await guard.getByRole('button', { name: 'Discard' }).click();
    await browserExpect(page).toHaveURL(/\/projects$/);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});
