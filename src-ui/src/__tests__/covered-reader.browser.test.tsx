import type { Page } from '@playwright/test';
import { expect, test } from 'vitest';
import { scrollBrowserFixture } from './scroll-browser-fixture';

/**
 * The phone reader's Back entry while a pane covers it, in real browser
 * history. As in the dock, the reader follows the store's open chat, unmounts
 * under the pane and re-attaches to the entry it finds.
 */
const fixture = `
import React, {useLayoutEffect, useState, useSyncExternalStore} from 'react';
import {flushSync} from 'react-dom';
import {createRoot} from 'react-dom/client';
import {ResponsiveDialogSurface} from './src-ui/src/components/ResponsiveDialogSurface';
import {registerDialogHistory} from './src-ui/src/components/dialog-history';
import {navigationStore} from './src-ui/src/contexts/navigation-store';
const probe = window.probe = {coverOnBack: false, landings: []};
window.addEventListener('popstate', () => probe.landings.push(history.state?.__stationDialog ?? 'page'), true);
const onBack = () => {
  if (!probe.coverOnBack) return;
  probe.coverOnBack = false;
  flushSync(() => probe.setPane(true));
};
const nativeBack = history.back.bind(history);
history.back = () => {
  nativeBack();
  onBack();
};
const navigateBack = navigation.back.bind(navigation);
navigation.back = options => {
  const result = navigateBack(options);
  onBack();
  return result;
};
probe.close = () => navigationStore.setActiveChat(null, 'replace');
probe.replace = (chat) => {probe.setPane(false); navigationStore.setActiveChat(chat, 'replace');};
let readers = 0;
function Reader({chat}) {
  const [id] = useState(() => {
    const marker = history.state?.__stationDialog;
    return marker?.startsWith('station-mobile-reader:') ? marker : 'station-mobile-reader:' + ++readers;
  });
  useLayoutEffect(() => registerDialogHistory(id, (reason) => {
    if (reason === 'back') navigationStore.setActiveChat(null);
  }, null, {adoptLiveEntry: true}), [id]);
  return <h1>{chat}</h1>;
}
function Pane({onClose}) {
  useLayoutEffect(() => registerDialogHistory('phone-pane-layer:1', onClose), []);
  return <h1>File</h1>;
}
function App() {
  const chat = useSyncExternalStore(navigationStore.subscribe, () => navigationStore.getSnapshot().activeChat);
  const [pane, setPane] = useState(false);
  const [sheet, setSheet] = useState(false);
  probe.setPane = setPane;
  if (pane) return <Pane onClose={() => setPane(false)} />;
  if (!chat) return <button onClick={() => navigationStore.setActiveChat('A')}>Open A</button>;
  return <>
    <Reader chat={chat} />
    <button onClick={() => setPane(true)}>Open file</button>
    <button onClick={() => setSheet(true)}>Files</button>
    {sheet && <ResponsiveDialogSurface ariaLabel="Files" layer="dialog" onClose={() => setSheet(false)}>
      <button onClick={() => setSheet(false)}>Choose file</button>
    </ResponsiveDialogSurface>}
  </>;
}
createRoot(document.getElementById('root')).render(<App />);
`;

async function withReader(run: (page: Page) => Promise<void>) {
  const { browser, page, errors } = await scrollBrowserFixture(fixture);
  page.setDefaultTimeout(5000);
  try {
    await page.getByRole('button', { name: 'Open A' }).click();
    await heading(page, 'A');
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}

const heading = (page: Page, name: string) =>
  page.getByRole('heading', { name, exact: true }).waitFor();
const probe = (page: Page, source: string) =>
  page.evaluate(`window.probe.${source}`);
const back = (page: Page) => page.evaluate(() => window.history.back());
/** No chat is open, and Back stopped on an entry no closed layer owns. */
const leftChat = async (page: Page) => {
  await page.getByRole('button', { name: 'Open A' }).waitFor();
  await expect
    .poll(() => page.evaluate(() => window.history.state?.__stationDialog))
    .toBeUndefined();
};

test('Back from a pane returns to the chat it covered, and the next Back leaves the chat', async () => {
  await withReader(async (page) => {
    await page.getByRole('button', { name: 'Open file' }).click();
    await heading(page, 'File');
    await back(page);
    await heading(page, 'A');
    await back(page);
    await leftChat(page);
  });
});

// This checks only that one press does not stop on the closed chat's own entry.
// It does NOT check that the chat stays closed: the page under the reader still
// holds the chat's address, so the store opens it again there.
test('one Back passes the entry of a chat closed while a pane covered it', async () => {
  await withReader(async (page) => {
    await page.getByRole('button', { name: 'Open file' }).click();
    await heading(page, 'File');
    await probe(page, 'close()');
    await back(page);
    await page
      .getByRole('heading', { name: 'File', exact: true })
      .waitFor({ state: 'detached' });
    expect(await probe(page, 'landings')).toEqual([
      'station-mobile-reader:1',
      'page',
    ]);
  });
});

test('a chat opened from the pane replaces the covered one, and Back does not return to it', async () => {
  await withReader(async (page) => {
    await page.getByRole('button', { name: 'Open file' }).click();
    await heading(page, 'File');
    await probe(page, "replace('B')");
    await heading(page, 'B');
    await back(page);
    await leftChat(page);
  });
});

test('a pane opened while its sheet is closing stays, over the chat', async () => {
  await withReader(async (page) => {
    await page.getByRole('button', { name: 'Files' }).click();
    await page.evaluate('window.probe.coverOnBack = true');
    await page.getByRole('button', { name: 'Choose file' }).click();
    await heading(page, 'File');
    await expect
      .poll(() => page.evaluate(() => window.history.state?.__stationDialog))
      .toBe('phone-pane-layer:1');
    await heading(page, 'File');
    await back(page);
    await heading(page, 'A');
  });
});
