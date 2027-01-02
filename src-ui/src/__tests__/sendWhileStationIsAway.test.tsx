/**
 * @vitest-environment jsdom
 *
 * A message sent while Station restarts for an update. The box emptied, then
 * the send fetched a part of the app from the Station that was away: the words
 * were neither sent nor shown, and every later message of that chat waited for
 * them. Real box, chat store, sending and browser queue; only Station's answers
 * and the app's own downloads are scripted.
 */

import { currentDeviceNoun } from '@kontourai/station-connect/current-device';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

/** What a part of the app does when a message asks for it. */
type Download = 'arrives' | 'fails' | 'breaks off' | 'hangs';
const parts = vi.hoisted(() => ({
  quotes: 'arrives' as Download,
  dispatch: 'arrives' as Download,
  delivery: 'arrives' as Download,
  /** The files asked for. */
  asked: [] as string[],
}));
const station = vi.hoisted(() => ({
  /** Whether it answers this page at all. */
  up: true,
  received: [] as string[],
}));

const download = vi.hoisted(
  () => (which: 'quotes' | 'dispatch' | 'delivery') => async () => {
    if (parts[which] === 'hangs') await new Promise(() => {});
    if (parts[which] === 'arrives') return;
    // As the build's import helper marks it: no answer means that it may still
    // come, while a Station that answers no longer has the file.
    const lost = parts[which] === 'breaks off' || !station.up;
    throw Object.assign(
      new TypeError(
        'Failed to fetch dynamically imported module: http://localhost/assets/part-abcdefgh.js',
      ),
      { [lost ? 'lost' : 'gone']: true },
    );
  },
);
vi.mock('../lib/retryableUiChunk', () => ({
  // A part is known by the file its import names.
  retryableUiChunk: (load: () => Promise<object>) => ({
    load: async () => {
      const file = /([\w-]+)(?:\.tsx?)?["']/.exec(String(load))?.[1] ?? '';
      parts.asked.push(file);
      if (file === 'quote-composition') await download('quotes')();
      if (file === 'composerForegroundDispatch') await download('dispatch')();
      if (file === 'deliveryLookup') await download('delivery')();
      return load();
    },
  }),
}));

vi.mock('../contexts/AgentsContext', () => ({
  useAgents: () => [],
  useAgent: () => ({ slug: 'codex', name: 'Codex' }),
}));
vi.mock('../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: 'http://station.test' }),
  useHostRequestAuthorityScope: () => undefined,
}));
vi.mock('../contexts/AuthorityPersistenceContext', () => ({
  useAuthorityPersistence: () => ({ namespace: 'fixture', status: 'verified' }),
}));
vi.mock('../contexts/AccountPreferencesContext', () => ({
  useAccountPreferences: () => ({ status: 'device-only' }),
}));
vi.mock('../contexts/ToastContext', () => ({
  useToast: () => ({ showToast: vi.fn() }),
}));
vi.mock('@kontourai/station-connect', () => ({
  useConnectionStatus: () => ({ status: station.up ? 'connected' : 'error' }),
}));

import { ActiveChatsProvider } from '../contexts/ActiveChatsContext';
import { activeChatsStore } from '../contexts/active-chats-store';
import { chatDraftsStore } from '../contexts/chat-drafts-store';
import { useChatInput } from '../hooks/useChatInput';
import { useOutboundQueueFlush } from '../hooks/useOutboundQueueFlush';
import { recheckOutboundTurn } from '../lib/deliveryLookup';
import {
  _resetOutboundQueueStorage,
  _setOutboundQueueStorage,
  outboundDispatch,
} from '../lib/outboundQueue';

const CHAT = 'codex:away';
const API = 'http://station.test';
const chatNow = () => activeChatsStore.getSnapshot()[CHAT];
const box = () => chatNow()?.input;
const notices = () =>
  (chatNow()?.ephemeralMessages ?? []).map(({ content }) => content);
const shown = () =>
  (chatNow()?.messages ?? [])
    .filter(({ role }) => role === 'user')
    .map(({ content }) => content);

/** The browser's own storage for messages on their way. */
function storage(full = false) {
  let stored: unknown;
  const write = (value: unknown) => {
    if (full) throw new DOMException('Full', 'QuotaExceededError');
    stored = value;
  };
  _setOutboundQueueStorage({
    getItem: async () => stored,
    setItem: async (_key, value) => write(value),
    updateItem: async (_key, updater) => write(updater(stored)),
  });
}

function open() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const { result, rerender, unmount } = renderHook(
    () => {
      useOutboundQueueFlush(API);
      return useChatInput({
        apiBase: API,
        sessionId: CHAT,
        agentSlug: 'codex',
        conversationId: CHAT,
        availableModels: [],
        attachmentCapabilities: { images: true, files: true },
      });
    },
    {
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>
          <ActiveChatsProvider>{children}</ActiveChatsProvider>
        </QueryClientProvider>
      ),
    },
  );
  const send = async (text: string) => {
    act(() => result.current.handleInputChange(text));
    await act(async () => {
      void result.current.handleSend();
      await Promise.resolve();
    });
  };
  return {
    send,
    result,
    unmount,
    /** Station goes, or comes back, and the page notices. */
    station: async (up: boolean) => {
      station.up = up;
      await act(async () => rerender());
    },
  };
}

beforeEach(() => {
  parts.quotes = parts.dispatch = parts.delivery = 'arrives';
  station.up = true;
  station.received = [];
  storage();
  activeChatsStore.initChat(CHAT, {
    agentSlug: 'codex',
    agentName: 'Codex',
    title: 'Ferry',
    conversationId: CHAT,
  });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (!station.up) throw new TypeError('Failed to fetch');
      const json = (data: unknown, status = 200) =>
        new Response(JSON.stringify(data), {
          status,
          headers: { 'content-type': 'application/json' },
        });
      if (url.includes('/turn-deliveries/'))
        return json({
          success: true,
          data: {
            outcome: 'not-received',
            conversationId: CHAT,
            clientTurnId: decodeURIComponent(url.split('/').at(-1)!),
          },
        });
      if (/\/orchestration\/chat(\/background)?$/.test(url)) {
        const body = JSON.parse(String(init?.body));
        station.received.push(body.message);
        return json({
          success: true,
          data: {
            sessionId: CHAT,
            providerTurnId: `turn:${body.clientTurnId}`,
            turnId: `turn:${body.clientTurnId}`,
          },
        });
      }
      return json({ success: true, data: [] });
    }),
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  _resetOutboundQueueStorage();
  chatDraftsStore.clear(CHAT);
  activeChatsStore.removeChat(CHAT);
});

test('a message sent while Station is away stays in the chat, and goes out once when it is back', async () => {
  const page = open();
  await page.station(false);
  // The first message of a fresh tab: nothing it needs was fetched before.
  parts.quotes = parts.dispatch = 'fails';
  await page.send('Please hold two bike spaces.');
  await waitFor(() =>
    expect(shown()).toEqual(['Please hold two bike spaces.']),
  );
  await waitFor(() => expect(chatNow()?.status).toBe('queued'));
  expect(await outboundDispatch.snapshot()).toEqual([
    expect.objectContaining({ content: 'Please hold two bike spaces.' }),
  ]);
  expect(box()).toBe('');
  parts.quotes = parts.dispatch = 'arrives';
  await page.station(true);
  await waitFor(() =>
    expect(station.received).toEqual(['Please hold two bike spaces.']),
  );
  // Gone and back once more: it doesn't go out a second time.
  await page.station(false);
  await page.station(true);
  await new Promise((resolve) => setTimeout(resolve, 500));
  expect(station.received).toHaveLength(1);
  page.unmount();
}, 20_000);

test('the note under a waiting message may ask first: it still goes out by itself, once', async () => {
  const page = open();
  await page.station(false);
  await page.send('Please hold two bike spaces.');
  await waitFor(() => expect(chatNow()?.status).toBe('queued'));
  const [row] = await outboundDispatch.snapshot();
  // Station is back, and the note looks before the queue has noticed.
  station.up = true;
  await act(async () => {
    expect(
      await recheckOutboundTurn(row!.clientTurnId, undefined, true),
    ).toBeUndefined();
  });
  await page.station(true);
  await waitFor(() =>
    expect(station.received).toEqual(['Please hold two bike spaces.']),
  );
  await new Promise((resolve) => setTimeout(resolve, 500));
  expect(station.received).toHaveLength(1);
  page.unmount();
}, 20_000);

test('two messages in a row while Station is away both stay, and go out in order', async () => {
  const page = open();
  await page.station(false);
  parts.quotes = parts.dispatch = 'fails';
  await page.send('one');
  await page.send('two');
  await waitFor(() => expect(shown()).toEqual(['one', 'two']));
  parts.quotes = parts.dispatch = 'arrives';
  await page.station(true);
  await waitFor(() => expect(station.received).toEqual(['one', 'two']), {
    timeout: 10_000,
  });
  page.unmount();
}, 20_000);

const quoted = () =>
  chatDraftsStore.addQuote(CHAT, {
    version: 1,
    kind: 'terminal',
    origin: API,
    excerpt: 'The ferry leaves at nine.',
  });

test('a quoted passage that needs a missing part returns with its words, and holds up nothing', async () => {
  const page = open();
  act(() => quoted());
  await page.station(false);
  parts.quotes = 'fails';
  await page.send('Is this still right?');
  await waitFor(() => expect(box()).toBe('Is this still right?'));
  expect(chatDraftsStore.getQuotes(CHAT)).toHaveLength(1);
  expect(notices()).toEqual([
    'Not sent. Station isn’t answering right now. Your words are still here.',
  ]);
  parts.quotes = 'arrives';
  await page.station(true);
  await page.send('Is this still right?');
  await waitFor(() => expect(station.received).toHaveLength(1));
  expect(station.received[0]).toContain('The ferry leaves at nine.');
  page.unmount();
}, 20_000);

test('after an update took this page’s files, it keeps the words and offers the reload', async () => {
  const page = open();
  act(() => quoted());
  parts.quotes = 'fails';
  await page.send('Is this still right?');
  await waitFor(() => expect(box()).toBe('Is this still right?'));
  expect(chatNow()?.ephemeralMessages).toEqual([
    expect.objectContaining({
      content:
        'Not sent. This page has to be reloaded first. Your words are still here.',
      action: expect.objectContaining({ label: 'Reload' }),
      sendFailure: true,
    }),
  ]);
  expect(chatDraftsStore.get(CHAT)).toBe('Is this still right?');
  page.unmount();
}, 20_000);

test('when only the connection broke off, it asks for no reload', async () => {
  const page = open();
  act(() => quoted());
  parts.quotes = 'breaks off';
  await page.send('Is this still right?');
  await waitFor(() => expect(box()).toBe('Is this still right?'));
  expect(notices()).toEqual([
    'Not sent. Loading took too long. Your words are still here.',
  ]);
  page.unmount();
}, 20_000);

test('after an update took the sending itself, the message returns and none is left to go out twice', async () => {
  const page = open();
  parts.dispatch = 'fails';
  await page.send('plain words');
  await waitFor(() => expect(box()).toBe('plain words'));
  expect(shown()).toEqual([]);
  expect(await outboundDispatch.snapshot()).toEqual([]);
  expect(notices()).toEqual([
    'Not sent. This page has to be reloaded first. Your words are back in the box.',
  ]);
  page.unmount();
}, 20_000);

test('a download that hangs counts as failed after a few seconds, and the next message goes', async () => {
  const page = open();
  act(() => quoted());
  parts.quotes = 'hangs';
  await page.send('with a quote');
  await waitFor(() => expect(box()).toBe('with a quote'), { timeout: 8_000 });
  // Station answers here, so it must not say otherwise.
  expect(notices()).toEqual([
    'Not sent. Loading took too long. Your words are still here.',
  ]);
  act(() => chatDraftsStore.removeQuote(CHAT, 0));
  await page.send('without one');
  await waitFor(() => expect(station.received).toEqual(['without one']));
  page.unmount();
}, 20_000);

test('with no room in the browser either, the words return to the box', async () => {
  storage(true);
  const page = open();
  await page.station(false);
  await page.send('keep me');
  await waitFor(() => expect(box()).toBe('keep me'));
  expect(shown()).toEqual([]);
  expect(notices().at(-1)).toMatch(/Your words are back in the box\.$/);
  expect(chatDraftsStore.get(CHAT)).toBe('keep me');
  page.unmount();
}, 20_000);

test('a start with Autopilot comes back instead of going out later without it', async () => {
  activeChatsStore.updateChat(CHAT, {
    startAutopilot: { seconds: 600, stationKey: 'fixture' },
  });
  const page = open();
  await page.station(false);
  parts.dispatch = 'fails';
  await page.send('build it while I sleep');
  await waitFor(() => expect(box()).toBe('build it while I sleep'));
  parts.dispatch = 'arrives';
  await page.station(true);
  await new Promise((resolve) => setTimeout(resolve, 500));
  expect(station.received).toEqual([]);
  page.unmount();
}, 20_000);

test('a message never waits without its file: both return to the box', async () => {
  // A file from before a reload: Station has it, the page only its number.
  const stage = {
    clientAttachmentId: 'file-1',
    stageId: 'stage-1',
    name: 'timetable.txt',
    status: 'ready',
  } as never;
  activeChatsStore.updateChat(CHAT, { attachmentStages: [stage] });
  const page = open();
  parts.dispatch = 'breaks off';
  await page.send('see the file');
  await waitFor(() => expect(box()).toBe('see the file'));
  expect(chatNow()?.attachmentStages).toEqual([
    expect.objectContaining({ stageId: 'stage-1' }),
  ]);
  expect(await outboundDispatch.snapshot()).toEqual([]);
  // Nothing goes out later by itself either.
  parts.dispatch = 'arrives';
  await page.station(false);
  await page.station(true);
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(station.received).toEqual([]);
  page.unmount();
}, 20_000);

test('a file returns to the box with its words', async () => {
  const file = {
    id: 'file-1',
    name: 'timetable.txt',
    type: 'text/plain',
    size: 2,
    data: 'data:text/plain;base64,aGk=',
  };
  activeChatsStore.updateChat(CHAT, { attachments: [file] });
  const page = open();
  parts.dispatch = 'fails';
  await page.send('see the file');
  await waitFor(() => expect(box()).toBe('see the file'));
  expect(chatNow()?.attachments).toEqual([
    expect.objectContaining({ id: 'file-1' }),
  ]);
  expect(await outboundDispatch.snapshot()).toEqual([]);
  page.unmount();
}, 20_000);

test('where data costs, the parts are fetched only once somebody writes', async () => {
  vi.stubGlobal('navigator', {
    ...window.navigator,
    userAgent: window.navigator.userAgent,
    onLine: true,
    connection: Object.assign(new EventTarget(), { saveData: true }),
  });
  parts.asked.length = 0;
  const page = open();
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(parts.asked).not.toContain('quote-composition');
  act(() => page.result.current.handleInputChange('H'));
  await waitFor(() => expect(parts.asked).toContain('quote-composition'));
  page.unmount();
});

test('a waiting message whose page can no longer ask about it says that a reload sends it', async () => {
  const page = open();
  await page.station(false);
  await page.send('still here');
  await waitFor(() => expect(chatNow()?.status).toBe('queued'));
  parts.delivery = 'fails';
  await page.station(true);
  const word = `This page has to be reloaded first. Your message waits ${currentDeviceNoun().location} and goes out then.`;
  await waitFor(() => expect(notices()).toContain(word));
  // Asked again meanwhile: it's said once.
  await page.station(false);
  await page.station(true);
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(notices().filter((notice) => notice === word)).toHaveLength(1);
  expect(station.received).toEqual([]);
  expect(await outboundDispatch.snapshot()).toHaveLength(1);
  page.unmount();
}, 20_000);
