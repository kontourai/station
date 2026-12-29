// @vitest-environment jsdom
import { voiceRegistry } from '@kontourai/station-sdk';
import { getSseRelease } from '@kontourai/station-sdk/client';
import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { activeChatsStore } from '../../contexts/active-chats-store';
import { useLiveSurface } from '../../live-surface/useLiveSurface';
import '../../providers/voice';
import { stageComposerAttachments } from '../attachment-staging-queue';
import { REFRESH_EVERY_MS, ROLL_CALL_MS } from '../hiddenTabKeeper';
import { HIDDEN_TAB_RELEASE_MS, startHiddenTabRules } from '../hiddenTabRules';
import {
  holdTabStreamsWhile,
  installHiddenTabStreamRelease,
  tabIsBusy,
} from '../hiddenTabStreams';

let hidden = false;
let focused = true;
const uninstall: (() => void)[] = [];

function show(visible: boolean) {
  hidden = !visible;
  document.dispatchEvent(new Event('visibilitychange'));
}

/** Web Locks for one browser: named, shared or exclusive, first come first served. */
function fakeLocks() {
  type Ask = { mode: string; run: () => void };
  const names = new Map<string, { held: string[]; waiting: Ask[] }>();
  const request = (
    name: string,
    options: LockOptions,
    callback: (lock: object | null) => unknown,
  ) =>
    new Promise((resolve, reject) => {
      if (!names.has(name)) names.set(name, { held: [], waiting: [] });
      const lock = names.get(name)!;
      const mode = options.mode ?? 'exclusive';
      const next = () => {
        while (lock.waiting.length) {
          const first = lock.waiting[0]!;
          const free =
            first.mode === 'shared'
              ? !lock.held.includes('exclusive')
              : lock.held.length === 0;
          if (!free) return;
          lock.waiting.shift();
          first.run();
        }
      };
      const ask: Ask = {
        mode,
        run: () => {
          lock.held.push(mode);
          Promise.resolve(callback({}))
            .then(resolve, reject)
            .finally(() => {
              lock.held.splice(lock.held.indexOf(mode), 1);
              next();
            });
        },
      };
      lock.waiting.push(ask);
      options.signal?.addEventListener('abort', () => {
        const at = lock.waiting.indexOf(ask);
        if (at < 0) return;
        lock.waiting.splice(at, 1);
        reject(new DOMException('aborted', 'AbortError'));
        next();
      });
      next();
    });
  const query = async () => ({
    pending: [...names].flatMap(([name, { waiting }]) =>
      waiting.map(({ mode }) => ({ name, mode })),
    ),
  });
  return { request, query };
}

/** What another tab of this browser says and holds. */
function otherTab(id: string, locks?: ReturnType<typeof fakeLocks>) {
  const channel = new BroadcastChannel('station-tabs');
  let visible = false;
  let leave: AbortController | undefined;
  channel.onmessage = ({ data }) => {
    if (data.type === 'who') channel.postMessage({ type: 'here', id, visible });
  };
  const left = () => {
    visible = false;
    leave?.abort();
  };
  return {
    show() {
      visible = true;
      leave = new AbortController();
      const { signal } = leave;
      void locks?.request(
        'station-visible-tab',
        { mode: 'shared' },
        () =>
          new Promise<void>((done) =>
            signal.addEventListener('abort', () => done()),
          ),
      );
      channel.postMessage({ type: 'shown', id });
    },
    hide() {
      left();
      channel.postMessage({ type: 'left', id });
    },
    /** Gone without a word. The browser still frees its locks. */
    crash() {
      left();
      channel.close();
    },
  };
}

/** Channels of one browser, delivered in order, never to the sender. */
class FakeChannel extends EventTarget {
  static open = new Set<FakeChannel>();
  onmessage: ((event: MessageEvent) => void) | null = null;
  constructor(readonly name: string) {
    super();
    FakeChannel.open.add(this);
  }
  postMessage(data: unknown) {
    for (const other of [...FakeChannel.open]) {
      if (other === this || other.name !== this.name) continue;
      queueMicrotask(() => {
        if (!FakeChannel.open.has(other)) return;
        const event = new MessageEvent('message', { data });
        other.dispatchEvent(event);
        other.onmessage?.(event);
      });
    }
  }
  close() {
    FakeChannel.open.delete(this);
  }
}

function useLocks(locks: ReturnType<typeof fakeLocks> | undefined) {
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: locks,
  });
}

describe('hidden tab streams (#6937)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    hidden = false;
    focused = true;
    vi.stubGlobal('BroadcastChannel', FakeChannel);
    vi.spyOn(document, 'hasFocus').mockImplementation(() => focused);
    for (const [key, get] of [
      ['hidden', () => hidden],
      ['visibilityState', () => (hidden ? 'hidden' : 'visible')],
    ] as const)
      vi.spyOn(document, key, 'get').mockImplementation(get as never);
  });
  afterEach(() => {
    for (const undo of uninstall.splice(0).reverse()) undo();
    useLocks(undefined);
    FakeChannel.open.clear();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });
  const install = () => uninstall.push(startHiddenTabRules(tabIsBusy));
  const wait = (ms = HIDDEN_TAB_RELEASE_MS) => vi.advanceTimersByTimeAsync(ms);

  test('a short look away changes nothing', async () => {
    useLocks(fakeLocks());
    install();
    show(false);
    await wait(HIDDEN_TAB_RELEASE_MS - 1);
    show(true);
    await wait();
    expect(getSseRelease()).toBe('none');
  });

  test('the only hidden tab keeps its main stream until it is shown', async () => {
    useLocks(fakeLocks());
    install();
    show(false);
    await wait();
    expect(getSseRelease()).toBe('secondary');
    show(true);
    expect(getSseRelease()).toBe('none');
  });

  describe.each(['with Web Locks', 'on plain HTTP, without them'])(
    '%s',
    (how) => {
      const secure = how === 'with Web Locks';
      const browser = () => {
        const locks = secure ? fakeLocks() : undefined;
        useLocks(locks);
        return (id: string) => otherTab(id, locks);
      };

      test('leaving a third tab makes the one before it let go at once', async () => {
        const tab = browser();
        install();
        const second = tab('b');
        show(false);
        second.show();
        await wait(0);
        expect(getSseRelease()).toBe('none');
        second.hide();
        tab('c').show();
        await wait(0);
        expect(getSseRelease()).toBe('all');
      });

      test('with two windows visible, the tab just left lets go at once', async () => {
        const tab = browser();
        install();
        tab('b').show();
        await wait(0);
        show(false);
        tab('c').show();
        await wait(0);
        expect(getSseRelease()).toBe('all');
      });

      test('stays off while a tab is visible, and takes over when it crashes', async () => {
        const tab = browser();
        install();
        const other = tab('zz');
        show(false);
        other.show();
        await wait();
        expect(getSseRelease()).toBe('all');
        other.crash();
        // Locks pass on at once. Without them the next roll call finds out.
        await wait(secure ? 0 : ROLL_CALL_MS + 2_000);
        expect(getSseRelease()).toBe('secondary');
        tab('b').show();
        await wait(0);
        expect(getSseRelease()).toBe('all');
        show(true);
        expect(getSseRelease()).toBe('none');
        await wait();
        expect(getSseRelease()).toBe('none');
      });

      test.each([
        { visible: 2, seen: ['none'] },
        { visible: 3, seen: ['none', 'secondary'] },
        { visible: 5, seen: ['all', 'none'] },
        { visible: 8, seen: ['all', 'none'] },
      ])(
        'of $visible visible windows, one not in use runs $seen in turn',
        async ({ visible, seen }) => {
          const tab = browser();
          install();
          for (let at = 1; at < visible; at += 1) tab(`w${at}`).show();
          await wait(0);
          expect(getSseRelease()).toBe('none');
          focused = false;
          window.dispatchEvent(new Event('blur'));
          const round = Math.max(REFRESH_EVERY_MS, visible * 2_000);
          let connected = 0;
          const states = new Set<string>();
          for (let at = 0; at < round; at += 50) {
            states.add(getSseRelease());
            if (getSseRelease() === 'none') connected += 50;
            await wait(50);
          }
          expect([...states].sort()).toEqual(seen);
          // Its own turn only, so the windows never crowd out the one in use.
          // The turn follows the real clock, which it reads every 250 ms.
          if (visible > 2) {
            expect(connected).toBeGreaterThanOrEqual(1_000);
            expect(connected).toBeLessThanOrEqual(1_500);
          }
          focused = true;
          window.dispatchEvent(new Event('focus'));
          expect(getSseRelease()).toBe('none');
        },
      );
    },
  );

  test('a tab shown just before the hidden one listens is not missed', async () => {
    const locks = fakeLocks();
    useLocks(locks);
    install();
    show(false);
    await wait();
    expect(getSseRelease()).toBe('secondary');
    show(true);
    show(false);
    // Waiting its turn while another tab is visible, which then goes away and
    // is replaced in the same instant.
    const first = otherTab('b', locks);
    first.show();
    await wait();
    expect(getSseRelease()).toBe('all');
    first.crash();
    otherTab('c', locks).show();
    await wait(0);
    expect(getSseRelease()).toBe('all');
  });

  test('a visible tab can claim its lock after the keeper missed its announcement', async () => {
    const locks = fakeLocks();
    useLocks(locks);
    install();
    show(false);
    const channel = new BroadcastChannel('station-tabs');
    const announce = () => channel.postMessage({ type: 'shown', id: 'late' });
    // Broadcast delivery can beat the shared request to the lock manager.
    announce();
    await wait();
    expect(getSseRelease()).toBe('secondary');
    const visible = new AbortController();
    const held = locks.request(
      'station-visible-tab',
      { mode: 'shared' },
      () => {
        if (visible.signal.aborted) return;
        announce();
        return new Promise<void>((done) =>
          visible.signal.addEventListener('abort', () => done()),
        );
      },
    );
    try {
      await wait(0);
      expect(getSseRelease()).toBe('all');
    } finally {
      // The visible process disappears without a final message.
      channel.close();
      visible.abort();
    }
    await held;
    await wait(0);
    expect(getSseRelease()).toBe('secondary');
  });

  test.each(['visible', 'left', 'closed', 'restored'])(
    'a delayed shared grant announces only a still visible tab (%s)',
    async (state) => {
      const locks = fakeLocks();
      useLocks(locks);
      const channel = new BroadcastChannel('station-tabs');
      const announcements: string[] = [];
      channel.onmessage = ({ data }) => {
        if (data.type === 'shown') announcements.push(data.id);
      };
      let grant!: () => void;
      const blocking = locks.request(
        'station-visible-tab',
        {},
        () =>
          new Promise<void>((resolve) => {
            grant = resolve;
          }),
      );
      install();
      await wait(0);
      expect(announcements).toHaveLength(1);
      if (state === 'left') show(false);
      if (state === 'closed') window.dispatchEvent(new Event('pagehide'));
      if (state === 'restored') {
        // A back/forward cache restore need not send a visibility change.
        window.dispatchEvent(
          new PageTransitionEvent('pagehide', { persisted: true }),
        );
        window.dispatchEvent(
          new PageTransitionEvent('pageshow', { persisted: true }),
        );
      }
      grant();
      await blocking;
      await wait(0);
      const visible = state === 'visible' || state === 'restored';
      expect(announcements).toHaveLength(visible ? 2 : 1);
      if (state === 'restored') {
        let acquired = false;
        const next = locks.request('station-visible-tab', {}, () => {
          acquired = true;
        });
        await wait(0);
        expect(acquired).toBe(false);
        window.dispatchEvent(
          new PageTransitionEvent('pagehide', { persisted: false }),
        );
        await wait(0);
        expect(acquired).toBe(true);
        await next;
      }
      channel.close();
    },
  );

  test('a shown message during the snapshot survives a cancelled shared request', async () => {
    const locks = fakeLocks();
    const query = locks.query;
    let resume!: () => void;
    let snapshots = 0;
    locks.query = async () => {
      snapshots++;
      const snapshot = await query();
      if (snapshots === 1)
        await new Promise<void>((done) => {
          resume = done;
        });
      return snapshot;
    };
    useLocks(locks);
    install();
    show(false);
    await wait();
    const channel = new BroadcastChannel('station-tabs');
    channel.postMessage({ type: 'shown', id: 'brief' });
    await wait(0);
    const pending = new AbortController();
    const request = locks.request(
      'station-visible-tab',
      { mode: 'shared', signal: pending.signal },
      () => {
        throw new Error('The cancelled tab must not acquire the lock');
      },
    );
    pending.abort();
    await expect(request).rejects.toMatchObject({ name: 'AbortError' });
    resume();
    await wait(0);
    expect(getSseRelease()).toBe('secondary');
    expect(snapshots).toBe(2);
    channel.close();
  });

  test('a tab opened in the background releases without waiting', async () => {
    const locks = fakeLocks();
    useLocks(locks);
    otherTab('b', locks).show();
    hidden = true;
    install();
    await wait(0);
    expect(getSseRelease()).toBe('all');
  });

  test('a tab hidden before its rules have loaded lets go at once, unless it is busy', async () => {
    vi.useRealTimers();
    let busy = true;
    uninstall.push(holdTabStreamsWhile(() => busy));
    useLocks(fakeLocks());
    otherTab('b', navigator.locks as never).show();
    uninstall.push(installHiddenTabStreamRelease());
    show(false);
    expect(getSseRelease()).toBe('none');
    busy = false;
    show(false);
    expect(getSseRelease()).toBe('all');
    show(true);
    expect(getSseRelease()).toBe('none');
  });

  test('a busy tab keeps everything, and releases once it is done', async () => {
    let busy = true;
    uninstall.push(holdTabStreamsWhile(() => busy));
    useLocks(fakeLocks());
    install();
    show(false);
    await wait(HIDDEN_TAB_RELEASE_MS * 3);
    expect(getSseRelease()).toBe('none');
    busy = false;
    await wait();
    expect(getSseRelease()).toBe('secondary');
  });

  test('a queued follow-up holds the stream that will send it', async () => {
    const chats = vi
      .spyOn(activeChatsStore, 'getSnapshot')
      .mockReturnValue({ chat: { queuedMessages: ['next'] } } as never);
    useLocks(fakeLocks());
    install();
    show(false);
    await wait();
    expect(getSseRelease()).toBe('none');
    chats.mockReturnValue({ chat: { queuedMessages: [] } } as never);
    await wait();
    expect(getSseRelease()).toBe('secondary');
  });

  test.each(['listening', 'transcribing'])(
    'dictation that is %s holds',
    async (state) => {
      uninstall.push(
        voiceRegistry.registerSTT({ id: 'test-stt', state } as never),
      );
      useLocks(fakeLocks());
      install();
      show(false);
      await wait();
      expect(getSseRelease()).toBe('none');
    },
  );

  test('an upload holds until it ends', async () => {
    const stop = new AbortController();
    vi.stubGlobal(
      'fetch',
      (_url: string, init: RequestInit) =>
        new Promise((_, reject) =>
          init.signal!.addEventListener('abort', () =>
            reject(init.signal!.reason),
          ),
        ),
    );
    const upload = stageComposerAttachments(
      'https://station.test',
      [
        {
          id: 'a',
          name: 'a.txt',
          type: 'text/plain',
          size: 5,
          data: 'data:text/plain;base64,aGVsbG8=',
        },
      ],
      stop.signal,
    ).catch(() => 'stopped');
    useLocks(fakeLocks());
    install();
    show(false);
    await wait();
    expect(getSseRelease()).toBe('none');
    stop.abort();
    expect(await upload).toBe('stopped');
    await wait();
    expect(getSseRelease()).toBe('secondary');
    vi.unstubAllGlobals();
  });

  test('an open Browser or Device pane holds until it closes', async () => {
    const pane = renderHook(() =>
      useLiveSurface({
        apiBase: 'https://station.test',
        surfaceId: 'screen',
        visibilityRef: { current: null },
        onFrame: () => {},
        transport: (() => new Promise(() => {})) as never,
      }),
    );
    useLocks(fakeLocks());
    install();
    show(false);
    await wait();
    expect(getSseRelease()).toBe('none');
    pane.unmount();
    await wait();
    expect(getSseRelease()).toBe('secondary');
  });
});
