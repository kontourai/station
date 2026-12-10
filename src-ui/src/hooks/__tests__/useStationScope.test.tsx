// @vitest-environment jsdom
/**
 * #6116: a Station switch keeps each Station's open chats and place, through
 * the REAL connection provider as the app configures it (`ApiBaseProvider`),
 * the real navigation store, chat store and notification opener. Before
 * this the URL and the dock's chat list outlived the switch, so the previous
 * Station's chat — title and all — showed on the next one.
 */
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const platform = vi.hoisted(() => {
  type Status = import('../../platform/native/types').BundledServerStatus;
  const listeners = new Set<() => void>();
  let status: Status | null = null;
  return {
    supervises: false,
    get status() {
      return status;
    },
    setStatus(next: Status | null) {
      status = next;
      for (const listener of listeners) listener();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
});

vi.mock('../../platform/PlatformProfileContext', () => ({
  nativeProfileRepository: () => {
    throw new Error('a browser profile has no native profile storage');
  },
  useNativeProfileSelection: () => async () => {},
  useNativeProfileStoreEpoch: () => 0,
  usePlatformProfile: () => ({
    isTauri: false,
    target: 'web',
    isMobile: false,
    isDesktop: false,
    supervisesBundledServer: platform.supervises,
    isDevBuild: false,
  }),
}));
vi.mock('../../platform/useBundledServerStatus', async () => {
  const { useSyncExternalStore } = await import('react');
  return {
    useBundledServerStatus: () =>
      useSyncExternalStore(platform.subscribe, () => platform.status),
  };
});

type Connect = typeof import('@kontourai/station-connect');
let navigationStore: typeof import('../../contexts/navigation-store').navigationStore;
let activeChatsStore: typeof import('../../contexts/active-chats-store').activeChatsStore;
let deviceSettingsStore: typeof import('../../lib/device-settings-store').deviceSettingsStore;
let context: ReturnType<Connect['useConnections']>;
const ids: Record<'A' | 'B', string> = { A: '', B: '' };

const here = () => `${window.location.pathname}${window.location.search}`;
const titles = () =>
  Object.values(activeChatsStore.getSnapshot()).map((chat) => chat.title);
const switchTo = (name: 'A' | 'B') =>
  act(async () => {
    await context.setActiveConnection(ids[name]);
  });
const handshake = (environmentId: string) => ({
  environmentId,
  authentication: { scheme: 'bearer' as const, protocolVersion: 1 },
});

/** Mounts a fresh tab: module singletons, storage and the URL it opened on. */
async function mount() {
  // A fresh tab: module singletons, storage and the URL it was opened on.
  vi.resetModules();
  localStorage.clear();
  sessionStorage.clear();
  window.history.replaceState(null, '', '/');
  const connect = await import('@kontourai/station-connect');
  const { ApiBaseProvider } = await import('../../contexts/ApiBaseContext');
  const { NavigationProvider } = await import(
    '../../contexts/NavigationContext'
  );
  const { NotificationStationOpener } = await import(
    '../../components/notifications/NotificationStationOpener'
  );
  ({ navigationStore } = await import('../../contexts/navigation-store'));
  ({ activeChatsStore } = await import('../../contexts/active-chats-store'));
  ({ deviceSettingsStore } = await import('../../lib/device-settings-store'));
  function ReadConnections() {
    context = connect.useConnections();
    return null;
  }
  await act(async () => {
    render(
      <ApiBaseProvider>
        <NavigationProvider>
          <ReadConnections />
          <NotificationStationOpener />
        </NavigationProvider>
      </ApiBaseProvider>,
    );
  });
  await act(async () => {
    ids.A = context.activeConnection!.id;
    context.reconcileHandshake(ids.A, handshake('env-a'));
    ids.B = context.addConnection('B', 'https://b.example').id;
    context.reconcileHandshake(ids.B, handshake('env-b'));
  });
}

const openChat = (key: string, title: string) =>
  activeChatsStore.initChat(key, {
    agentSlug: 'assistant',
    agentName: 'Assistant',
    title,
    conversationId: `conv-${key}`,
  });

afterEach(() => {
  cleanup();
});

describe('a Station switch', () => {
  beforeEach(async () => {
    await mount();
    expect(context.activeConnection?.id).toBe(ids.A);
  });

  test("shows none of the previous Station's chats and lands on Home the first time", async () => {
    act(() => {
      activeChatsStore.initChat('a1', {
        agentSlug: 'assistant',
        agentName: 'Assistant',
        title: 'Release notes on A',
        conversationId: 'conv-a1',
      });
      navigationStore.navigate('/projects/alpha', {
        chat: 'a1',
        dock: 'open',
      });
    });
    const entries = window.history.length;
    await switchTo('B');
    expect(titles()).toEqual([]);
    expect(here()).toBe('/');
    expect(navigationStore.getSnapshot().activeChat).toBeFalsy();
    expect(navigationStore.getSnapshot().isDockOpen).toBe(false);
    // Replaced, not pushed.
    expect(window.history.length).toBe(entries);
  });

  test('switching back returns the chats and the place each Station was left at', async () => {
    act(() => {
      activeChatsStore.initChat('a1', {
        agentSlug: 'assistant',
        agentName: 'Assistant',
        title: 'Release notes on A',
        conversationId: 'conv-a1',
      });
      navigationStore.setLayout('alpha', 'board');
    });
    act(() => navigationStore.updateParams({ chat: 'a1', dock: 'open' }));
    const leftOnA = here();
    expect(deviceSettingsStore.get('chatDockProjectSlug')).toBe('alpha');

    await switchTo('B');
    expect(navigationStore.lastProject).toBeNull();
    // A Project of A's is not this Station's default for a new chat.
    expect(deviceSettingsStore.get('chatDockProjectSlug')).toBeNull();
    act(() => {
      activeChatsStore.initChat('b1', {
        agentSlug: 'assistant',
        agentName: 'Assistant',
        title: 'Triage on B',
        conversationId: 'conv-b1',
      });
      navigationStore.navigate('/settings');
    });

    await switchTo('A');
    expect(titles()).toEqual(['Release notes on A']);
    expect(here()).toBe(leftOnA);
    expect(navigationStore.getSnapshot().activeChat).toBe('a1');
    expect(navigationStore.lastProject).toBe('alpha');
    expect(navigationStore.lastProjectLayout).toBe('board');
    expect(deviceSettingsStore.get('chatDockProjectSlug')).toBe('alpha');

    await switchTo('B');
    expect(titles()).toEqual(['Triage on B']);
    expect(here()).toBe('/settings');
  });

  test('a settled change nobody chose (the active Station removed) moves the chats and the place together', async () => {
    act(() => {
      activeChatsStore.initChat('a1', {
        agentSlug: 'assistant',
        agentName: 'Assistant',
        title: 'Release notes on A',
        conversationId: 'conv-a1',
      });
      navigationStore.navigate('/projects/alpha');
    });
    // Removing the active Station: the store settles on another by itself.
    await act(async () => context.removeConnection(ids.A));
    expect(context.activeConnection?.id).toBe(ids.B);
    expect(titles()).toEqual([]);
    // The URL never names a chat the dock no longer holds.
    expect(here()).toBe('/');
  });

  test("a notification that switches Station opens its own conversation, not the Station's remembered place", async () => {
    const { requestNotificationOpen } = await import(
      '../../lib/notificationStationOpen'
    );
    await switchTo('B');
    act(() => navigationStore.navigate('/settings'));
    await switchTo('A');
    await act(async () => {
      requestNotificationOpen({
        pathname: '/',
        params: { chat: 'b-thread', dock: 'open' },
        stationId: 'env-b',
      });
      for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
    });
    expect(context.activeConnection?.id).toBe(ids.B);
    expect(window.location.pathname).toBe('/');
    expect(navigationStore.getSnapshot().activeChat).toBe('b-thread');
  });
});

describe("desktop's own Station restarting", () => {
  const running =
    (): import('../../platform/native/types').BundledServerStatus => ({
      phase: 'running',
      attempt: 1,
      maxAttempts: 3,
      apiBase: 'http://127.0.0.1:4555',
      port: 4555,
      lastExitCode: null,
      nextRetryInMs: null,
      logPath: null,
      ownership: 'sidecar',
      canRunInBackground: false,
      failClosed: false,
      message: '',
    });

  beforeEach(async () => {
    platform.supervises = true;
    platform.setStatus(running());
    await mount();
    await act(async () => {
      await context.setActiveConnection('managed-loopback');
    });
    expect(context.activeConnection?.id).toBe('managed-loopback');
  });

  afterEach(() => {
    platform.supervises = false;
    platform.setStatus(null);
  });

  test('the store falling back to another Station while it restarts is not a switch', async () => {
    act(() => {
      openChat('l1', 'Local work');
      navigationStore.navigate('/projects/alpha', { chat: 'l1', dock: 'open' });
    });
    const before = here();
    await act(async () =>
      platform.setStatus({
        ...running(),
        phase: 'restarting',
        apiBase: null,
        port: null,
      }),
    );
    // The store fell back to a saved Station by itself.
    expect(context.activeConnection?.id).not.toBe('managed-loopback');
    expect(titles()).toEqual(['Local work']);
    expect(here()).toBe(before);
    await act(async () => platform.setStatus(running()));
    expect(context.activeConnection?.id).toBe('managed-loopback');
    expect(titles()).toEqual(['Local work']);
    expect(here()).toBe(before);
  });
});

describe("desktop whose own Station's status never arrives", () => {
  beforeEach(async () => {
    // Unsettled for good (the native adapter never answered): only a
    // person's switch moves anything.
    platform.supervises = true;
    platform.setStatus(null);
    await mount();
    expect(context.activeConnection?.id).toBe(ids.A);
  });

  afterEach(() => {
    platform.supervises = false;
  });

  test("a person's switch still carries the chats and the place", async () => {
    act(() => {
      openChat('a1', 'Release notes on A');
      navigationStore.navigate('/projects/alpha', { chat: 'a1', dock: 'open' });
    });
    const leftOnA = here();
    // Nothing settled ever entered A: B must not adopt what A's tab holds.
    await switchTo('B');
    expect(titles()).toEqual([]);
    expect(here()).toBe('/');
    await switchTo('A');
    expect(titles()).toEqual(['Release notes on A']);
    expect(here()).toBe(leftOnA);
  });
});
