import type { Page } from '@playwright/test';
import { expect, test } from 'vitest';
import { scrollBrowserFixture } from './scroll-browser-fixture';

// This fixture controls the replacement's delivery, not history delivery:
// every wrapped Back calls Chromium immediately, before mounting the reader.
const fixture = `
import React, {StrictMode, useRef, useState} from 'react';
import {flushSync} from 'react-dom';
import {createRoot} from 'react-dom/client';
import {ResponsiveDialogSurface} from './src-ui/src/components/ResponsiveDialogSurface';
import {DialogHistoryHostBoundary} from './src-ui/src/components/DialogHistoryHost';
import {registerDialogHistory} from './src-ui/src/components/dialog-history';
window.layerApi = {register: registerDialogHistory, closed: []};
history.replaceState({}, '', '/earlier');
history.pushState({}, '', '/inventory');
const handoff = window.handoff = {backs: 0, pops: 0, replacementAt: 1,
  synthetic: false, afterOpen: null, stackedReader: false, openedAtPops: null,
  rejectPublication: false, mountedBeforePop: false};
const nativePush = history.pushState.bind(history);
history.pushState = (state, title, url) => {
  if (handoff.rejectPublication && handoff.pops > 0 && state?.__stationDialog) {
    throw new DOMException('Queued history publication rejected', 'SecurityError');
  }
  nativePush(state, title, url);
};
const onBack = () => {
  handoff.backs += 1;
  if (handoff.backs === handoff.replacementAt) {
    flushSync(() => handoff.openReader());
    handoff.openedAtPops = handoff.pops;
    handoff.mountedBeforePop = document.querySelector('[role="dialog"][aria-label="Chat inventory"]') !== null;
    if (handoff.afterOpen === 'unmount') flushSync(() => handoff.closeReader());
    if (handoff.afterOpen === 'remove-host') flushSync(() => handoff.removeHost());
    if (handoff.afterOpen === 'navigate') {
      history.replaceState({...history.state}, '', '/changed');
      window.dispatchEvent(new PopStateEvent('popstate'));
    }
    if (handoff.synthetic) window.dispatchEvent(new PopStateEvent('popstate'));
  }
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
window.addEventListener('popstate', event => { if (event.isTrusted) handoff.pops += 1; });
function App() {
  const [step, setStep] = useState('closed');
  const [outer, setOuter] = useState(false);
  const [details, setDetails] = useState(false);
  const [closes, setCloses] = useState(0);
  const trigger = useRef(null);
  handoff.openReader = () => {setStep('reader'); setDetails(handoff.stackedReader);};
  handoff.closeReader = () => setStep('closed');
  return <>
    <button ref={trigger} onClick={() => setStep('actions')}>Actions</button>
    <button onClick={() => {setOuter(true); setStep('actions');}}>Stacked actions</button>
    <output id="closes">{closes}</output>
    {outer && <ResponsiveDialogSurface key="older" ariaLabel="Older dialog"
      layer="dialog" onClose={() => setOuter(false)}><p>Older content</p></ResponsiveDialogSurface>}
    {step === 'actions' && <ResponsiveDialogSurface key="actions" ariaLabel="Actions"
      layer="popover" onClose={() => setStep('closed')}>
      <button onClick={() => setOuter(false)}>Discard older dialog</button>
      <button onClick={() => setStep('closed')}>Show inventory</button>
    </ResponsiveDialogSurface>}
    {step === 'reader' && <ResponsiveDialogSurface key="reader" ariaLabel="Chat inventory"
      layer="dialog" returnFocusTarget={trigger.current}
      onClose={() => {setCloses(n => n + 1); setStep('closed');}}>
      <p>Inventory body</p>
    </ResponsiveDialogSurface>}
    {details && <ResponsiveDialogSurface key="details" ariaLabel="Inventory details"
      layer="dialog" onClose={() => setDetails(false)}><p>Details body</p></ResponsiveDialogSurface>}
  </>;
}
function Outlet() {
  const [shown, setShown] = useState(true);
  handoff.removeHost = () => setShown(false);
  return shown ? <DialogHistoryHostBoundary><App/></DialogHistoryHostBoundary> : <p>Host removed</p>;
}
createRoot(document.getElementById('root')).render(
  <StrictMode><Outlet/></StrictMode>);
`;

interface Handoff {
  backs: number;
  pops: number;
  replacementAt: number;
  synthetic: boolean;
  afterOpen: 'unmount' | 'remove-host' | 'navigate' | null;
  stackedReader: boolean;
  rejectPublication: boolean;
  openedAtPops: number | null;
  mountedBeforePop: boolean;
}

async function readHandoff(page: Page) {
  return page.evaluate(() => {
    const { backs, pops, openedAtPops, mountedBeforePop } = (
      window as unknown as { handoff: Handoff }
    ).handoff;
    return {
      backs,
      pops,
      openedAtPops,
      mountedBeforePop,
      marker: history.state?.__stationDialog ?? null,
      pathname: location.pathname,
    };
  });
}

test.each([
  { older: false, synthetic: false, pops: 1 },
  { older: true, synthetic: false, pops: 2 },
  { older: true, synthetic: true, pops: 2 },
])(
  'a replacement survives native cleanup (older=$older, synthetic=$synthetic)',
  async ({ older, synthetic, pops }) => {
    const { browser, page, errors } = await scrollBrowserFixture(fixture);
    try {
      await page.evaluate(
        ({ replacementAt, synthetic }) => {
          Object.assign((window as unknown as { handoff: Handoff }).handoff, {
            replacementAt,
            synthetic,
          });
        },
        { replacementAt: pops, synthetic },
      );
      await page
        .getByRole('button', {
          name: older ? 'Stacked actions' : 'Actions',
          exact: true,
        })
        .click();
      await page
        .getByRole('dialog', { name: 'Actions', exact: true })
        .waitFor();
      if (older) {
        await page
          .getByRole('button', { name: 'Discard older dialog' })
          .click();
        await page
          .getByRole('dialog', { name: 'Older dialog' })
          .waitFor({ state: 'detached' });
      }
      await page.getByRole('button', { name: 'Show inventory' }).click();
      await page.waitForFunction(
        (count) =>
          (window as unknown as { handoff: Handoff }).handoff.pops >= count,
        pops,
      );
      const landed = await readHandoff(page);
      expect(landed.openedAtPops).toBe(pops - 1);
      expect(landed.mountedBeforePop).toBe(true);
      expect(landed.backs).toBe(pops);
      expect(landed.pops).toBe(pops);
      expect(landed.pathname).toBe('/inventory');
      expect(landed.marker).toBeTruthy();
      expect(await page.locator('#closes').textContent()).toBe('0');
      await page.getByRole('dialog', { name: 'Chat inventory' }).waitFor();

      await page.evaluate(() => history.back());
      await page
        .getByRole('dialog', { name: 'Chat inventory' })
        .waitFor({ state: 'detached' });
      expect(await page.locator('#closes').textContent()).toBe('1');
      expect((await readHandoff(page)).pathname).toBe('/inventory');
      await page.waitForFunction(
        () => document.activeElement?.textContent === 'Actions',
      );
      await page.evaluate(() => history.back());
      await page.waitForURL('http://station.test/earlier');
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
);

test.each(['unmount', 'remove-host', 'navigate'] as const)(
  'an unpublished replacement stays inert after %s',
  async (afterOpen) => {
    const { browser, page, errors } = await scrollBrowserFixture(fixture);
    try {
      await page.evaluate((value) => {
        (window as unknown as { handoff: Handoff }).handoff.afterOpen = value;
      }, afterOpen);
      await page.getByRole('button', { name: 'Actions', exact: true }).click();
      await page
        .getByRole('dialog', { name: 'Actions', exact: true })
        .waitFor();
      await page.getByRole('button', { name: 'Show inventory' }).click();
      await page.waitForFunction(
        () => (window as unknown as { handoff: Handoff }).handoff.pops === 1,
      );
      await page.getByRole('dialog').waitFor({ state: 'detached' });
      expect(await readHandoff(page)).toMatchObject({
        backs: 1,
        pops: 1,
        pathname: '/inventory',
        marker: null,
      });
      if (afterOpen === 'navigate') {
        expect(await page.locator('#closes').textContent()).toBe('1');
      }
      await page.evaluate(() => history.back());
      await page.waitForURL('http://station.test/earlier');
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
);

// #5876: Chromium pushes an entry for a fragment change and fires a trusted
// popstate with no state, which is what Back fires. The dialog stays.
test('a fragment-only navigation keeps the open dialog, and Back still closes it', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(fixture);
  try {
    await page.evaluate(() => {
      // No reader replacement in this journey: Back is plain Back.
      (window as unknown as { handoff: Handoff }).handoff.replacementAt = -1;
    });
    await page.getByRole('button', { name: 'Actions', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Actions', exact: true });
    await dialog.waitFor();

    await page.evaluate(() => {
      location.hash = 'anything';
    });
    await page.waitForFunction(
      () => (window as unknown as { handoff: Handoff }).handoff.pops === 1,
    );
    expect(await page.evaluate(() => location.hash)).toBe('#anything');
    expect(await dialog.count()).toBe(1);

    // Back undoes the fragment change and lands on the dialog's own entry.
    await page.evaluate(() => history.back());
    await page.waitForFunction(() => location.hash === '');
    expect(await dialog.count()).toBe(1);
    expect((await readHandoff(page)).marker).toBeTruthy();

    await page.evaluate(() => history.back());
    await dialog.waitFor({ state: 'detached' });
    expect((await readHandoff(page)).pathname).toBe('/inventory');
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

// #5876, found again in review: set back to the address the dialog was opened
// on, a fragment change is still a new entry and not a Back.
test('a fragment changed and set back to the address the dialog opened on keeps it through Back and Forward, and a route change closes it', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(fixture);
  try {
    await page.evaluate(() => {
      (window as unknown as { handoff: Handoff }).handoff.replacementAt = -1;
      location.hash = 'original';
    });
    await page.getByRole('button', { name: 'Actions', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Actions', exact: true });
    await dialog.waitFor();

    await page.evaluate(() => {
      location.hash = 'other';
    });
    await page.waitForFunction(() => location.hash === '#other');
    expect(await dialog.count()).toBe(1);
    await page.evaluate(() => {
      location.hash = 'original';
    });
    await page.waitForFunction(() => location.hash === '#original');
    expect(await dialog.count()).toBe(1);

    await page.evaluate(() => history.back());
    await page.waitForFunction(() => location.hash === '#other');
    expect(await dialog.count()).toBe(1);
    await page.evaluate(() => history.forward());
    await page.waitForFunction(() => location.hash === '#original');
    expect(await dialog.count()).toBe(1);

    // A route change is not a fragment change: the dialog closes.
    await page.evaluate(() => {
      history.pushState({}, '', '/elsewhere');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await dialog.waitFor({ state: 'detached' });
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

// #5876, round 2: a query rewrite gives a fragment entry state; Back and
// Forward onto it must still read as a fragment entry.
test('a fragment entry whose query was rewritten keeps the dialog on Back and Forward', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(fixture);
  try {
    await page.evaluate(() => {
      (window as unknown as { handoff: Handoff }).handoff.replacementAt = -1;
    });
    await page.getByRole('button', { name: 'Actions', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Actions', exact: true });
    await dialog.waitFor();
    await page.evaluate(() => {
      location.hash = 'section';
    });
    await page.waitForFunction(() => location.hash === '#section');
    await page.evaluate(() => {
      history.replaceState(
        { ...(history.state ?? {}), __stationNavigationIndex: 7 },
        '',
        `${location.pathname}?dock=1${location.hash}`,
      );
    });
    await page.evaluate(() => history.back());
    await page.waitForFunction(() => location.hash === '');
    expect(await dialog.count()).toBe(1);
    await page.evaluate(() => history.forward());
    await page.waitForFunction(() => location.hash === '#section');
    expect(await dialog.count()).toBe(1);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

// #5876, round 3: the same layer opened again over a fragment entry its
// earlier registration stamped closes on Back.
test('a layer opened again under the same id over a fragment entry it stamped before closes on Back', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(fixture);
  try {
    await page.evaluate(() => {
      // No reader replacement: this test drives the layer itself.
      (window as unknown as { handoff: Handoff }).handoff.replacementAt = -1;
      const api = (
        window as unknown as { layerApi: { register: any; closed: string[] } }
      ).layerApi;
      const host = { removed: false };
      (window as unknown as { layerHost: typeof host }).layerHost = host;
      (window as unknown as { layerRelease: () => void }).layerRelease =
        api.register(
          'draft-layer',
          (reason: string) => api.closed.push(reason),
          host,
        );
      location.hash = 'section';
    });
    await page.waitForFunction(() => location.hash === '#section');
    await page.evaluate(() => {
      const w = window as unknown as {
        layerHost: { removed: boolean };
        layerRelease: () => void;
      };
      w.layerHost.removed = true;
      w.layerRelease();
    });
    await page.waitForTimeout(100);
    await page.evaluate(() => {
      const w = window as unknown as {
        layerHost: { removed: boolean };
        layerApi: { register: any; closed: string[] };
      };
      w.layerHost.removed = false;
      w.layerApi.register(
        'draft-layer',
        (reason: string) => w.layerApi.closed.push(reason),
        w.layerHost,
      );
    });
    await page.waitForTimeout(100);
    expect(await page.evaluate(() => (window as any).layerApi.closed)).toEqual(
      [],
    );
    await page.evaluate(() => history.back());
    await page.waitForFunction(
      () => (window as any).layerApi.closed.length > 0,
    );
    expect(await page.evaluate(() => (window as any).layerApi.closed)).toEqual([
      'back',
    ]);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test('jumping two entries back onto an older fragment dismisses the dialog', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(fixture);
  try {
    await page.evaluate(() => {
      (window as unknown as { handoff: Handoff }).handoff.replacementAt = -1;
      location.hash = 'old';
    });
    await page.waitForURL('http://station.test/inventory#old');
    await page.evaluate(() => {
      location.hash = 'current';
    });
    await page.waitForURL('http://station.test/inventory#current');
    await page.getByRole('button', { name: 'Actions', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Actions', exact: true });
    await dialog.waitFor();
    await page.evaluate(() => history.go(-2));
    await page.waitForURL('http://station.test/inventory#old');
    await dialog.waitFor({ state: 'detached' });
    expect(await page.evaluate(() => history.state)).toBeNull();
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test('Forward keeps skipping a dismissed layer at the end of history', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(fixture);
  try {
    await page.evaluate(() => {
      (window as unknown as { handoff: Handoff }).handoff.replacementAt = -1;
    });
    await page.getByRole('button', { name: 'Actions', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Actions', exact: true });
    await dialog.waitFor();
    await page.evaluate(() => history.back());
    await dialog.waitFor({ state: 'detached' });

    for (const expectedPops of [3, 5]) {
      await page.evaluate(() => history.forward());
      await page.waitForFunction(
        (count) =>
          (window as unknown as { handoff: Handoff }).handoff.pops === count,
        expectedPops,
      );
      expect(await readHandoff(page)).toMatchObject({
        marker: null,
        pathname: '/inventory',
      });
    }
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test('Back and Forward skip a closed dialog between the page and its fragment', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(fixture);
  try {
    await page.evaluate(() => {
      (window as unknown as { handoff: Handoff }).handoff.replacementAt = -1;
    });
    await page.getByRole('button', { name: 'Actions', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Actions', exact: true });
    await dialog.waitFor();
    await page.evaluate(() => {
      location.hash = 'section';
    });
    await page.waitForURL('http://station.test/inventory#section');
    await page.getByRole('button', { name: 'Show inventory' }).click();
    await dialog.waitFor({ state: 'detached' });
    const { pops } = await readHandoff(page);
    await page.evaluate(() => history.back());
    await page.waitForFunction(
      (count) =>
        (window as unknown as { handoff: Handoff }).handoff.pops === count,
      pops + 2,
    );
    expect((await readHandoff(page)).marker).toBeNull();
    expect(new URL(page.url()).hash).toBe('');
    await page.evaluate(() => history.forward());
    await page.waitForURL('http://station.test/inventory#section');
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

const linkedReaderFixture = (sourcePath: string) => `
import {DIALOG_HISTORY_KEY, registerDialogHistory} from './src-ui/src/components/dialog-history';
import {
  isTranscriptChatLinkEntry,
  navigationStore,
} from './src-ui/src/contexts/navigation-store';

document.getElementById('root').innerHTML = \`
  <button type="button">Open Chat A</button>
  <a href="/?surface=chat&session=b">Read Chat B</a>
  <a href="#anything">Change fragment</a>
  <output>Inbox</output>
\`;
const output = document.querySelector('output');
const renderReader = () => {
  output.textContent = isTranscriptChatLinkEntry()
    ? 'Chat B'
    : navigationStore.getSnapshot().activeChat ?? 'Inbox';
};
const registerReader = () => {
  const marker = history.state?.[DIALOG_HISTORY_KEY];
  const id = typeof marker === 'string' && marker.startsWith('station-mobile-reader:')
    ? marker : 'station-mobile-reader:fixture';
  registerDialogHistory(id, () => {
    navigationStore.setActiveChat(null);
  }, null, { adoptLiveEntry: true });
};
navigationStore.subscribe(renderReader);
if (isTranscriptChatLinkEntry()) {
  registerReader();
  renderReader();
} else {
  navigationStore.navigate(${JSON.stringify(sourcePath)}, undefined, { replace: true });
}
document.querySelector('button').onclick = () => {
  navigationStore.setActiveChat('Chat A');
  registerReader();
};
document.querySelector('a').onclick = event => {
  event.preventDefault();
  navigationStore.navigate('/', { surface: 'chat', session: 'b' }, { transcriptChatLink: true });
};
`;

test.each([
  { method: 'same-page link', sourcePath: '/' },
  { method: 'address navigation', sourcePath: '/' },
  { method: 'address navigation', sourcePath: '/agents' },
])(
  'a linked phone reader opened on $sourcePath survives $method and three Back presses',
  async ({ method, sourcePath }) => {
    const { browser, page, errors } = await scrollBrowserFixture(
      linkedReaderFixture(sourcePath),
      [],
      { isMobile: true, hasTouch: true },
    );
    try {
      const reader = page.getByRole('status');
      await page.getByRole('button', { name: 'Open Chat A' }).click();
      expect(await reader.textContent()).toBe('Chat A');
      await page.getByRole('link', { name: 'Read Chat B' }).click();
      expect(await reader.textContent()).toBe('Chat B');
      const linkedUrl = page.url();
      const readIndex = () =>
        page.evaluate(() => history.state?.__stationNavigationIndex);
      const linkedIndex = await readIndex();

      if (method === 'same-page link') {
        await page.getByRole('link', { name: 'Change fragment' }).click();
      } else {
        await page.goto(`${linkedUrl}#anything`);
      }
      await page.waitForURL(`${linkedUrl}#anything`);
      expect(await reader.textContent()).toBe('Chat B');
      expect(
        await page.evaluate(() => history.state?.__stationTranscriptChatLink),
      ).toBe(true);
      expect(await readIndex()).toBe(linkedIndex + 1);

      await page.goBack();
      await page.waitForURL(linkedUrl);
      expect(await reader.textContent()).toBe('Chat B');
      expect(await readIndex()).toBe(linkedIndex);
      await page.goBack();
      await expect.poll(() => reader.textContent()).toBe('Chat A');
      await page.goBack();
      await expect.poll(() => reader.textContent()).toBe('Inbox');
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
);

test('reloading a linked phone reader fragment reattaches without another Back step', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(
    linkedReaderFixture('/'),
    [],
    { isMobile: true, hasTouch: true },
  );
  try {
    const reader = page.getByRole('status');
    await page.getByRole('button', { name: 'Open Chat A' }).click();
    await page.getByRole('link', { name: 'Read Chat B' }).click();
    const linkedUrl = page.url();
    await page.getByRole('link', { name: 'Change fragment' }).click();
    await page.waitForURL(`${linkedUrl}#anything`);
    const entries = await page.evaluate(() => history.length);

    await page.reload();
    await expect.poll(() => reader.textContent()).toBe('Chat B');
    expect(await page.evaluate(() => history.length)).toBe(entries);
    await page.goBack();
    await page.waitForURL(linkedUrl);
    expect(await reader.textContent()).toBe('Chat B');
    await page.goBack();
    await expect.poll(() => reader.textContent()).toBe('Chat A');
    await page.goBack();
    await expect.poll(() => reader.textContent()).toBe('Inbox');
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test('live replacements publish in order after cleanup and Back closes each once', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(fixture);
  try {
    await page.evaluate(() => {
      (window as unknown as { handoff: Handoff }).handoff.stackedReader = true;
    });
    await page.getByRole('button', { name: 'Actions', exact: true }).click();
    await page.getByRole('button', { name: 'Show inventory' }).click();
    await page.waitForFunction(
      () => (window as unknown as { handoff: Handoff }).handoff.pops === 1,
    );
    await page
      .getByRole('dialog', { name: 'Inventory details', exact: true })
      .waitFor();
    await page.evaluate(() => history.back());
    await page
      .getByRole('dialog', { name: 'Inventory details', exact: true })
      .waitFor({ state: 'detached' });
    expect(
      await page
        .getByRole('dialog', { name: 'Chat inventory', exact: true })
        .count(),
    ).toBe(1);
    expect((await readHandoff(page)).pathname).toBe('/inventory');
    await page.evaluate(() => history.back());
    await page
      .getByRole('dialog', { name: 'Chat inventory', exact: true })
      .waitFor({ state: 'detached' });
    expect(await page.locator('#closes').textContent()).toBe('1');
    expect((await readHandoff(page)).pathname).toBe('/inventory');
    await page.evaluate(() => history.back());
    await page.waitForURL('http://station.test/earlier');
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test('a rejected queued History write cancels unpublished readers and propagates the error', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(fixture);
  try {
    await page.evaluate(() => {
      Object.assign((window as unknown as { handoff: Handoff }).handoff, {
        rejectPublication: true,
        stackedReader: true,
      });
    });
    await page.getByRole('button', { name: 'Actions', exact: true }).click();
    await page.getByRole('button', { name: 'Show inventory' }).click();
    await page.waitForFunction(
      () => (window as unknown as { handoff: Handoff }).handoff.pops === 1,
    );
    expect(errors).toEqual(['Queued history publication rejected']);
    await page.getByRole('dialog').waitFor({ state: 'detached' });
    expect(await page.locator('#closes').textContent()).toBe('1');
    expect(await readHandoff(page)).toMatchObject({
      backs: 1,
      pops: 1,
      marker: null,
      pathname: '/inventory',
    });
    await page.evaluate(() => history.back());
    await page.waitForURL('http://station.test/earlier');
  } finally {
    await browser.close();
  }
});
