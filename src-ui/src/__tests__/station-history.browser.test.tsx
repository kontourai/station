import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect as browserExpect, chromium, webkit } from '@playwright/test';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { holdDialogBack } from '../../../tests/helpers/hold-dialog-back';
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

const phone = `
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ChoiceMenu } from './src-ui/src/components/ChoiceMenu';
import { InlineLink } from './src-ui/src/components/InlineLink';
import { SectionNavigation } from './src-ui/src/components/SectionNavigation';
import { NavigationProvider, useNavigation } from './src-ui/src/contexts/NavigationContext';
import { useSectionNavigation } from './src-ui/src/hooks/useSectionNavigation';
import { ActionOverflowMenu } from './src-ui/src/components/ActionOverflowMenu';
import { SearchableChoice } from './src-ui/src/components/SearchableChoice';
import { ShortcutsCheatsheet } from './src-ui/src/components/ShortcutsCheatsheet';
import { KeyboardShortcutsProvider } from './src-ui/src/contexts/KeyboardShortcutsContext';
import { navigationStore } from './src-ui/src/contexts/navigation-store';
import { startStationHistory } from './src-ui/src/contexts/station-history';
import { YouCard } from './src-ui/src/views/settings/YouCard';

startStationHistory();
function Settings() {
  const [choice,setChoice]=useState("full");
  const sections = {chat:'chat',appearance:'appearance',permissions:'permissions',general:'General',alerts:'Notifications'};
  const {activeSection,navigateToSection,hrefForSection}=useSectionNavigation(
    Object.keys(sections),'chat',{queryKey:'view',clearHighlightOnNavigate:true}
  );
  return <>
    <ChoiceMenu fieldId="maximize" label="Maximize" value={choice} onChange={setChoice}
      options={[{id:"full",label:"Fill the screen"},{id:"bar",label:"Keep the bar"}]}/>
    <InlineLink to="/settings?view=appearance">Appearance</InlineLink>
    <SectionNavigation label="Settings section" activeKey={activeSection}
      onNavigate={navigateToSection} items={Object.entries(sections).map(([key,label])=>({key,label,href:hrefForSection(key)}))}/>
    {activeSection==='general' && <YouCard/>}
    {activeSection==='alerts' && <h2>Notifications</h2>}
  </>;
}
function Phone() {
  const [open, setOpen] = useState(false);
  const {pathname}=useNavigation();
  return <>
    <InlineLink to="/settings?view=chat">Chat settings</InlineLink>
    <InlineLink to="/settings?view=general">General settings</InlineLink>
    {pathname==='/settings' && <Settings/>}
    <button onClick={() => setOpen(true)}>Shortcuts</button>
    <ShortcutsCheatsheet isOpen={open} onClose={() => setOpen(false)} />
    <ActionOverflowMenu presentation="sheet" label="Actions" actions={[
      {key:'more',label:'Shortcuts',onSelect:()=>setOpen(true)}
    ]}/>
    <SearchableChoice label="Page" noun="pages" value="/"
      options={[{id:'/',label:'Home'},{id:'/settings',label:'Settings'}]}
      onChange={id => navigationStore.navigate(id)} />
    <button onClick={() => navigationStore.navigate('/projects')}>Projects</button>
    <button onClick={() => navigationStore.navigate('/agents')}>Agents</button>
  </>;
}
createRoot(document.getElementById('root')).render(
  <NavigationProvider><KeyboardShortcutsProvider><Phone/></KeyboardShortcutsProvider></NavigationProvider>);
`;

// Choose a section while the browser still owes the profile dialog its Back.
// Only the account data is a fixture. The card, dialog and URL writer are real.
test.each([
  [390, 'Cancel'],
  [390, 'Escape'],
  [1440, 'Cancel'],
  [1440, 'Escape'],
] as const)(
  'Notifications survives closing the profile at %ipx with %s',
  async (width, close) => {
    const { browser, page, errors } = await scrollBrowserFixture(
      phone,
      [
        {
          name: 'sample-profile',
          setup(builder) {
            builder.onLoad(
              { filter: /[\\/]header[\\/]AccountIdentity\.tsx$/ },
              () => ({
                contents: `export const useAccountIdentity = () => ({
          key: 'sample', name: 'Sample', avatar: 'S', preferences: { name: 'Sample' }
        })`,
              }),
            );
          },
        },
      ],
      { viewport: { width, height: 844 }, hasTouch: width === 390 },
    );
    try {
      for (const file of ['index.css', 'views/page-layout.css']) {
        await page.addStyleTag({
          content: resolveCssImports(resolve(import.meta.dirname, '..', file)),
        });
      }
      await page.getByRole('link', { name: 'General settings' }).click();
      await page
        .getByRole('region', { name: 'You' })
        .getByRole('button', { name: 'Change…' })
        .click();
      const dialog = page.getByRole('dialog', {
        name: 'Change name and picture',
      });
      await browserExpect(dialog).toBeVisible();
      await page.waitForFunction(() => !!history.state?.__stationDialog);
      const back = await page.evaluateHandle(holdDialogBack);
      if (close === 'Escape') await page.keyboard.press('Escape');
      else await dialog.getByRole('button', { name: 'Cancel' }).click();
      await browserExpect(dialog).toHaveCount(0);
      expect(await back.evaluate((step) => step.pending())).toBe(true);
      if (width === 390)
        await page
          .getByRole('combobox', { name: 'Settings section' })
          .selectOption({ label: 'Notifications' });
      else await page.getByRole('link', { name: 'Notifications' }).click();
      const heading = page.getByRole('heading', { name: 'Notifications' });
      await browserExpect(heading).toBeVisible();
      await back.evaluate((step) => step.release());
      await browserExpect(page).toHaveURL(/\/settings\?view=alerts$/);
      await browserExpect(heading).toBeVisible();
      await page.goBack();
      await browserExpect(page).toHaveURL(/\/settings\?view=general$/);
      await browserExpect(
        page.getByRole('region', { name: 'You' }),
      ).toBeVisible();
      await browserExpect(dialog).toHaveCount(0);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
);

test.for(['chromium', 'webkit'] as const)(
  'a slow menu Back preserves the link and setting chosen after it (%s)',
  async (engine, context) => {
    if (engine === 'webkit' && !existsSync(webkit.executablePath()))
      context.skip('Playwright WebKit is not installed');
    const { browser, page, errors } = await scrollBrowserFixture(
      phone,
      [],
      { hasTouch: true, isMobile: true },
      undefined,
      { browserType: engine === 'webkit' ? webkit : chromium },
    );
    try {
      if (engine === 'chromium') {
        const session = await page.context().newCDPSession(page);
        await session.send('Emulation.setCPUThrottlingRate', { rate: 4 });
      }
      await page.getByRole('link', { name: 'Chat settings' }).tap();
      const picker = page.getByRole('combobox', { name: 'Settings section' });
      await browserExpect(picker).toHaveValue('chat');
      await page
        .getByRole('button', { name: 'Maximize, Fill the screen' })
        .tap();
      await page.waitForFunction(() => !!history.state?.__stationDialog);
      const back = await page.evaluateHandle(holdDialogBack);
      await page.getByRole('menuitemradio', { name: 'Keep the bar' }).tap();
      await browserExpect(page.getByRole('menu')).toHaveCount(0);
      expect(await back.evaluate((step) => step.pending())).toBe(true);
      await page.getByRole('link', { name: 'Appearance' }).tap();
      await browserExpect(picker).toHaveValue('appearance');
      await picker.selectOption('permissions');
      await browserExpect(picker).toHaveValue('permissions');
      await back.evaluate((step) => step.release());
      await browserExpect(page).toHaveURL(/view=permissions$/);
      await browserExpect(picker).toHaveValue('permissions');
      await page.goBack();
      await browserExpect(page).toHaveURL(/view=chat$/);
      await browserExpect(picker).toHaveValue('chat');
      await browserExpect(
        page.getByRole('button', { name: 'Maximize, Keep the bar' }),
      ).toBeVisible();
      await browserExpect(page.getByRole('menu')).toHaveCount(0);
      await page.goForward();
      await browserExpect(picker).toHaveValue('permissions');
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
);

test.for(['chromium', 'webkit'] as const)(
  'phone sheets close once and the last choice survives a late Back (%s)',
  async (engine, context) => {
    if (engine === 'webkit' && !existsSync(webkit.executablePath()))
      context.skip('Playwright WebKit is not installed');
    const { browser, page, errors } = await scrollBrowserFixture(
      phone,
      [],
      { hasTouch: true, isMobile: true },
      undefined,
      { browserType: engine === 'webkit' ? webkit : chromium },
    );
    try {
      await page.addStyleTag({
        content: resolveCssImports(
          resolve(import.meta.dirname, '../index.css'),
        ),
      });
      const button = (name: string) =>
        page.getByRole('button', { name, exact: true });
      const sheet = page.locator('.responsive-surface-overlay[data-sheet]');
      const opened = async () => {
        await browserExpect(sheet).toBeVisible();
        await page.waitForFunction(() => !!history.state?.__stationDialog);
      };
      const closed = async () => {
        await browserExpect(sheet).toHaveCount(0);
        await page.waitForFunction(() => !history.state?.__stationDialog);
        await browserExpect(page).toHaveURL('http://station.test/');
      };
      await button('Shortcuts').click();
      await opened();
      await page.keyboard.press('Escape');
      await closed();
      await button('Actions').click();
      await opened();
      await page.goBack();
      await closed();
      await button('Actions').click();
      await opened();
      await sheet.click({ position: { x: 8, y: 8 } });
      await closed();
      await button('Page, Home').click();
      await opened();
      await page.getByLabel('Filter pages').fill('Settings');
      await button('Settings').click();
      await browserExpect(page).toHaveURL('http://station.test/settings');
      await browserExpect(sheet).toHaveCount(0);
      await page.goBack();
      await closed();

      await button('Shortcuts').click();
      await opened();
      const release = await page.evaluateHandle(holdDialogBack);
      await button('Close keyboard shortcuts').click();
      await browserExpect(sheet).toHaveCount(0);
      await button('Projects').click();
      await browserExpect(page).toHaveURL('http://station.test/projects');
      await button('Agents').click();
      await browserExpect(page).toHaveURL('http://station.test/agents');
      await release.evaluate((step) => step.release());
      await browserExpect(page).toHaveURL('http://station.test/agents');
      await page.goBack();
      await closed();
      await page.goForward();
      await browserExpect(page).toHaveURL('http://station.test/agents');
      await page.goBack();
      await closed();

      // A WebView may ignore the cleanup Back entirely. The chosen page
      // still opens immediately and the user's next Back is theirs.
      await button('Shortcuts').click();
      await opened();
      const refused = await page.evaluateHandle(holdDialogBack);
      await button('Close keyboard shortcuts').click();
      await browserExpect(sheet).toHaveCount(0);
      await button('Projects').click();
      await browserExpect(page).toHaveURL('http://station.test/projects');
      expect(await refused.evaluate((step) => step.pending())).toBe(true);
      await page.goBack();
      await closed();
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
);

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
