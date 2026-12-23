// @vitest-environment jsdom
import { voiceRegistry } from '@kontourai/station-sdk';
import { getSseRelease } from '@kontourai/station-sdk/client';
import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { activeChatsStore } from '../../contexts/active-chats-store';
import { useLiveSurface } from '../../live-surface/useLiveSurface';
import '../../providers/voice';
import { stageComposerAttachments } from '../attachment-staging-queue';
import {
  HIDDEN_TAB_RELEASE_MS,
  holdTabStreamsWhile,
  installHiddenTabStreamRelease,
} from '../hiddenTabStreams';

let hidden = false;
const uninstall: (() => void)[] = [];

function show(visible: boolean) {
  hidden = !visible;
  document.dispatchEvent(new Event('visibilitychange'));
}

/** Web Locks for one name, shared by the "other tab" and the page. */
function fakeLocks() {
  let held = false;
  const waiting: (() => void)[] = [];
  const run = async (callback: (lock: object) => unknown) => {
    held = true;
    await callback({});
    held = false;
    waiting.shift()?.();
  };
  const request = (
    _name: string,
    options: LockOptions,
    callback: (lock: object | null) => unknown,
  ): Promise<unknown> => {
    if (!held) return run(callback);
    if (options.ifAvailable) return Promise.resolve(callback(null));
    return new Promise((resolve, reject) => {
      const grant = () => resolve(run(callback));
      waiting.push(grant);
      options.signal?.addEventListener('abort', () => {
        const at = waiting.indexOf(grant);
        if (at < 0) return;
        waiting.splice(at, 1);
        reject(new DOMException('aborted', 'AbortError'));
      });
    });
  };
  /** Another hidden tab takes the lock; call the result to close that tab. */
  const otherTab = () => {
    let close = () => {};
    void request(
      'other',
      {},
      () => new Promise<void>((done) => (close = done)),
    );
    return () => close();
  };
  return { request, otherTab };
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
    for (const [key, get] of [
      ['hidden', () => hidden],
      ['visibilityState', () => (hidden ? 'hidden' : 'visible')],
    ] as const)
      vi.spyOn(document, key, 'get').mockImplementation(get as never);
  });
  afterEach(() => {
    for (const undo of uninstall.splice(0).reverse()) undo();
    useLocks(undefined);
    vi.restoreAllMocks();
    vi.useRealTimers();
  });
  const install = () => uninstall.push(installHiddenTabStreamRelease());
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

  test('a second hidden tab releases everything, then takes over', async () => {
    const locks = fakeLocks();
    const closeOther = locks.otherTab();
    useLocks(locks);
    install();
    show(false);
    await wait();
    expect(getSseRelease()).toBe('all');
    closeOther();
    await wait(0);
    expect(getSseRelease()).toBe('secondary');
  });

  test('a shown tab leaves the queue and gives the lock back', async () => {
    const locks = fakeLocks();
    const closeOther = locks.otherTab();
    useLocks(locks);
    install();
    show(false);
    await wait();
    show(true);
    closeOther();
    await wait(0);
    expect(getSseRelease()).toBe('none');
    const granted = vi.fn();
    await locks.request('other', { ifAvailable: true }, granted);
    expect(granted).toHaveBeenCalledWith({});
  });

  test('without Web Locks every hidden tab keeps its main stream', async () => {
    useLocks(undefined);
    install();
    show(false);
    await wait();
    expect(getSseRelease()).toBe('secondary');
  });

  test('a tab opened in the background releases without waiting', async () => {
    const locks = fakeLocks();
    locks.otherTab();
    useLocks(locks);
    hidden = true;
    install();
    await wait(0);
    expect(getSseRelease()).toBe('all');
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
