import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from '../../../__tests__/scroll-browser-fixture';

test('chat memory opens from More, works by keyboard and keeps the transcript notice visible', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(`
    import {createRoot} from 'react-dom/client';
    import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
    import {setClientCredentialResolver} from '@kontourai/station-sdk/client';
    import {NavigationProvider} from './src-ui/src/contexts/NavigationContext';
    import {ChatDockHeaderMoreMenu} from './src-ui/src/components/chat-dock/ChatDockHeaderMoreMenu';
    import {useChatMemoryAction} from './src-ui/src/components/chat-dock/useChatMemoryAction';
    import ChatMemoryDialog from './src-ui/src/components/chat-dock/ChatMemoryDialog';
    const authority={apiBase:location.origin,authorityKey:'host',isCurrent:()=>true};
    setClientCredentialResolver(()=>({origin:location.origin,requestAuthority:authority}));
    function Host() {
      const {actions,dialog}=useChatMemoryAction({authority,session:{conversationId:'chat'}});
      return <>
        <ChatDockHeaderMoreMenu actions={[...actions,{key:'other',label:'Other',onSelect:()=>{}}]}/>
        {dialog && <ChatMemoryDialog {...dialog}/>}
      </>;
    }
    createRoot(document.getElementById('root')).render(<QueryClientProvider client={new QueryClient()}><NavigationProvider><Host/></NavigationProvider></QueryClientProvider>);
  `);
  try {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.addStyleTag({
      content: resolveCssImports(resolve('src-ui/src/index.css')),
    });
    let mode = 'normal';
    await page.route('**/api/knowledge/memory/chats/chat', (route) => {
      if (route.request().method() === 'PUT')
        mode = route.request().postDataJSON().mode;
      return route.fulfill({ json: { success: true, data: { mode } } });
    });
    const more = page.getByRole('button', { name: 'More dock actions' });
    await more.click();
    await page.getByRole('menuitem', { name: 'Private memory' }).click();
    const normal = page.getByRole('radio', { name: 'Normal' });
    const manage = page.getByRole('button', { name: 'Manage memories' });
    await manage.waitFor();
    expect(await manage.isEnabled()).toBe(true);
    await normal.focus();
    await page.keyboard.press('ArrowDown');
    const choice = page.getByRole('radio', {
      name: 'Don’t remember this chat',
    });
    expect(await choice.isChecked()).toBe(true);
    expect(await manage.isDisabled()).toBe(true);
    const save = page.getByRole('button', { name: 'Save' });
    for (const theme of ['light', 'dark'])
      for (const width of [390, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        await page.evaluate((v) => {
          document.documentElement.dataset.theme = v;
          document.body.dataset.theme = v;
        }, theme);
        for (const locator of [
          save,
          page.getByText(/Chat history stays saved/),
          ...(await page.getByRole('dialog').locator('label').all()),
        ]) {
          await locator.click({ trial: true });
          const box = (await locator.boundingBox())!;
          expect(box.x).toBeGreaterThanOrEqual(0);
          expect(box.x + box.width).toBeLessThanOrEqual(width);
          expect(box.y + box.height).toBeLessThanOrEqual(900);
          if (
            width === 390 &&
            (await locator.evaluate((el) => el.tagName !== 'P'))
          )
            expect(box.height).toBeGreaterThanOrEqual(44);
        }
        const manageBox = (await manage.boundingBox())!;
        const saveBox = (await save.boundingBox())!;
        expect(manageBox.x).toBeGreaterThanOrEqual(0);
        expect(manageBox.y).toBe(saveBox.y);
        expect(manageBox.x + manageBox.width).toBeLessThanOrEqual(saveBox.x);
        if (width === 390) expect(manageBox.height).toBeGreaterThanOrEqual(44);
        await choice.focus();
        await page.screenshot({
          path: resolve(`.surface/chat-memory/${theme}-${width}.png`),
        });
      }
    await save.click();
    await page.getByRole('dialog').waitFor({ state: 'hidden' });
    expect(mode).toBe('read-only');
    // ResponsiveDialogSurface restores focus on the next animation frame.
    await more.and(page.locator(':focus')).waitFor({ timeout: 3000 });
    await more.click();
    await page.getByRole('menuitem', { name: 'Private memory' }).click();
    await manage.focus();
    await page.keyboard.press('Enter');
    await page.waitForURL(
      (url) =>
        url.pathname === '/settings' &&
        url.searchParams.get('view') === 'knowledge',
    );
    expect(await page.getByRole('dialog').count()).toBe(0);
    expect(mode).toBe('read-only');
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 30000);

test('a draft choice closes with one support check and no write', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(`
    import {useState} from 'react';
    import {createRoot} from 'react-dom/client';
    import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
    import {setClientCredentialResolver} from '@kontourai/station-sdk/client';
    import ChatMemoryDialog from './src-ui/src/components/chat-dock/ChatMemoryDialog';
    const authority={apiBase:location.origin,authorityKey:'host',isCurrent:()=>true};
    setClientCredentialResolver(()=>({origin:location.origin,requestAuthority:authority}));
    function Draft() {
      const [mode, setMode] = useState('normal');
      const [trigger, setTrigger] = useState();
      return <>
        <button onClick={e=>setTrigger(e.currentTarget)}>{mode}</button>
        {trigger && <ChatMemoryDialog authority={authority} returnFocusTarget={trigger}
          draft={{mode,onPick:setMode}} onClose={()=>setTrigger()}/>}
      </>;
    }
    createRoot(document.getElementById('root')).render(<QueryClientProvider client={new QueryClient()}><Draft/></QueryClientProvider>);
  `);
  try {
    const requests: string[] = [];
    await page.route('**/api/**', (route) => {
      const request = route.request();
      requests.push(`${request.method()} ${new URL(request.url()).pathname}`);
      return route.fulfill({
        json: {
          success: true,
          data: { modes: ['normal', 'read-only', 'temporary'] },
        },
      });
    });
    await page.getByRole('button', { name: 'normal' }).click();
    await page.getByRole('radio', { name: 'Temporary' }).click();
    await page.getByRole('button', { name: 'Use for this chat' }).click();
    await page
      .getByRole('button', { name: 'temporary' })
      .and(page.locator(':focus'))
      .waitFor({ timeout: 3000 });
    expect(requests).toEqual(['GET /api/knowledge/memory/chat-modes']);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 30000);
