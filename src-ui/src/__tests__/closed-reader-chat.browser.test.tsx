import type { Page } from '@playwright/test';
import { expect, test } from 'vitest';
import { scrollBrowserFixture } from './scroll-browser-fixture';

/**
 * Back after a chat is closed from its own menu on a phone, in real browser
 * history. As in the dock, the reader follows the store's open chat, keeps one
 * history id for its life, and the menu is a sheet over it.
 */
const fixture = `
import React, {useLayoutEffect, useState, useSyncExternalStore} from 'react';
import {createRoot} from 'react-dom/client';
import {ResponsiveDialogSurface} from './src-ui/src/components/ResponsiveDialogSurface';
import {registerDialogHistory} from './src-ui/src/components/dialog-history';
import {navigationStore} from './src-ui/src/contexts/navigation-store';
const probe = window.probe = {shown: []};
probe.open = (chat, intent) => navigationStore.setActiveChat(chat, intent);
const READER = 'station-mobile-reader:1';
function Reader({chat}) {
  useLayoutEffect(() => registerDialogHistory(READER, (reason) => {
    if (reason === 'back') navigationStore.setActiveChat(null);
  }, null, {adoptLiveEntry: true}), [chat]);
  return <h1>{chat}</h1>;
}
function App() {
  const state = useSyncExternalStore(navigationStore.subscribe, () => navigationStore.getSnapshot());
  const chat = state.activeChat;
  const [menu, setMenu] = useState(false);
  const [next, setNext] = useState(null);
  probe.setNext = setNext;
  useLayoutEffect(() => {probe.shown.push(chat ?? 'list')}, [chat]);
  const close = () => {
    setMenu(false);
    navigationStore.closeReaderChat(READER, [chat]);
    navigationStore.setActiveChat(next, 'replace');
  };
  return <>
    <p>{state.pathname}</p>
    {chat ? <Reader chat={chat} /> : <>
      <h1>Chats</h1>
      <button onClick={() => navigationStore.setActiveChat('A')}>Open A</button>
    </>}
    {chat && <button onClick={() => setMenu(true)}>Chat actions</button>}
    {menu && <ResponsiveDialogSurface ariaLabel="Chat actions" layer="dialog" onClose={() => setMenu(false)}>
      <button onClick={close}>Close chat</button>
    </ResponsiveDialogSurface>}
  </>;
}
navigationStore.navigate('/projects');
navigationStore.navigate('/');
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
const at = (page: Page, path: string) =>
  page.getByText(path, { exact: true }).waitFor();
const go = (page: Page, delta: number) =>
  page.evaluate((by) => window.history.go(by), delta);
const probe = (page: Page, source: string) =>
  page.evaluate(`window.probe.${source}`);
const settled = (page: Page) =>
  page.evaluate(() => new Promise((done) => setTimeout(done, 300)));
async function closeFromMenu(page: Page) {
  await page.getByRole('button', { name: 'Chat actions' }).click();
  await page.getByRole('button', { name: 'Close chat' }).click();
}

test('one Back after closing a chat leaves the page, and never shows the chat', async () => {
  await withReader(async (page) => {
    await closeFromMenu(page);
    await heading(page, 'Chats');
    await settled(page);
    await probe(page, 'shown.splice(0)');
    await go(page, -1);
    await at(page, '/projects');
    await settled(page);
    expect(await probe(page, 'shown')).toEqual([]);

    // Forward passes the same entries, to the list the person closed onto.
    await go(page, 1);
    await at(page, '/');
    await settled(page);
    await heading(page, 'Chats');
    expect(await probe(page, 'shown')).toEqual([]);
  });
});

test('Back from an open chat returns to the list, then leaves the page', async () => {
  await withReader(async (page) => {
    await go(page, -1);
    await heading(page, 'Chats');
    await at(page, '/');
    await go(page, -1);
    await at(page, '/projects');
  });
});

test('a closed chat that is opened again keeps its own Back', async () => {
  await withReader(async (page) => {
    await closeFromMenu(page);
    await heading(page, 'Chats');
    await settled(page);
    await page.getByRole('button', { name: 'Open A' }).click();
    await heading(page, 'A');
    await go(page, -1);
    await heading(page, 'Chats');
    await at(page, '/');
    await go(page, -1);
    await at(page, '/projects');
  });
});

test('closing one of several open chats shows the next, whose Back returns to the list', async () => {
  await withReader(async (page) => {
    await probe(page, "setNext('B')");
    await closeFromMenu(page);
    await heading(page, 'B');
    await settled(page);
    await go(page, -1);
    await heading(page, 'Chats');
    await at(page, '/');
    await settled(page);
    await go(page, -1);
    await at(page, '/projects');
    expect(await probe(page, 'shown')).toEqual(['list', 'A', 'B', 'list']);
  });
});

test('Back from a chat that covers a closed one returns to the list, not to the closed chat', async () => {
  await withReader(async (page) => {
    await probe(page, "open('B', 'replace')");
    await heading(page, 'B');
    await closeFromMenu(page);
    await heading(page, 'Chats');
    await settled(page);
    await probe(page, 'shown.splice(0)');
    await go(page, -1);
    await at(page, '/projects');
    await settled(page);
    expect(await probe(page, 'shown')).toEqual([]);
  });
});

/** Safari before 26.2 cannot say where entries sit. */
const withoutPositions = (page: Page) =>
  page.evaluate(() =>
    Object.defineProperty(window, 'navigation', { value: undefined }),
  );

test('without entry positions, Back never shows the closed chat', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(fixture);
  page.setDefaultTimeout(5000);
  try {
    await withoutPositions(page);
    await page.getByRole('button', { name: 'Open A' }).click();
    await heading(page, 'A');
    await closeFromMenu(page);
    await heading(page, 'Chats');
    await settled(page);
    await probe(page, 'shown.splice(0)');
    // Two of these presses show nothing new here.
    for (let press = 0; press < 3; press++) {
      await go(page, -1);
      await settled(page);
    }
    await at(page, '/projects');
    expect(await probe(page, 'shown')).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test('without entry positions, Back from a menu keeps a chat that was closed and opened again', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(fixture);
  page.setDefaultTimeout(5000);
  try {
    await withoutPositions(page);
    await page.getByRole('button', { name: 'Open A' }).click();
    await heading(page, 'A');
    await closeFromMenu(page);
    await heading(page, 'Chats');
    await settled(page);
    await page.getByRole('button', { name: 'Open A' }).click();
    await heading(page, 'A');
    await page.getByRole('button', { name: 'Chat actions' }).click();
    await go(page, -1);
    await settled(page);
    await heading(page, 'A');
    await go(page, -1);
    await heading(page, 'Chats');
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});
