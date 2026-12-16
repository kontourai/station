// @vitest-environment jsdom
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  admitBoundNewChatIntent,
  dispatchNewChatIntent,
  dockAcceptsNewChatIntent,
  OPEN_NEW_CHAT_EVENT,
  openNewChatDraft,
  readNewChatIntent,
  startBindingRefusal,
  stationIdentityKey,
} from '../newChatIntent';

const listeners: Array<(event: Event) => void> = [];
function listen(listener: (event: Event) => void) {
  listeners.push(listener);
  window.addEventListener(OPEN_NEW_CHAT_EVENT, listener);
}
afterEach(() => {
  for (const listener of listeners.splice(0))
    window.removeEventListener(OPEN_NEW_CHAT_EVENT, listener);
});

const event = (detail: unknown) =>
  new CustomEvent(OPEN_NEW_CHAT_EVENT, { detail });

describe('a dock says whether it took the intent', () => {
  test('with no dock listening the sender is told nobody took it', () => {
    expect(dispatchNewChatIntent({ initialPrompt: 'x' })).toBe(false);
  });

  test('a listener that only reads it has not taken it', () => {
    const read = vi.fn();
    listen(read);
    expect(dispatchNewChatIntent({ initialPrompt: 'x' })).toBe(false);
    expect(read).toHaveBeenCalledTimes(1);
  });

  test('a dock that accepts it says so', () => {
    listen((e) => e.preventDefault());
    expect(dispatchNewChatIntent({ initialPrompt: 'x' })).toBe(true);
  });
});

// Review FI-1: Home's starts, selections and hand-offs are the ambient
// dock's; a project-scoped dock must leave every one of them alone.
describe('opening a draft when a dock may not be listening yet', () => {
  const take = (event: Event) => event.preventDefault();

  test('a listening dock takes it at once, and Chat is not shown again', async () => {
    listen(take);
    const showChat = vi.fn();
    await expect(openNewChatDraft({}, showChat)).resolves.toBe(true);
    expect(showChat).not.toHaveBeenCalled();
  });

  test('shows Chat once, then offers the draft until a dock takes it', async () => {
    const offered = vi.fn();
    listen(offered);
    const showChat = vi.fn(() => {
      // The dock that was shown starts listening a few frames later.
      setTimeout(() => listen(take), 40);
    });
    await expect(openNewChatDraft({}, showChat)).resolves.toBe(true);
    expect(showChat).toHaveBeenCalledTimes(1);
    expect(offered.mock.calls.length).toBeGreaterThan(1);
  });

  test('says nobody took it once the frames to wait run out', async () => {
    const offered = vi.fn();
    listen(offered);
    await expect(openNewChatDraft({}, vi.fn(), 3)).resolves.toBe(false);
    // Once before Chat was shown, then once per frame waited.
    expect(offered).toHaveBeenCalledTimes(4);
  });

  test('a kept draft is reported to the sender through the intent', () => {
    const onDraftKept = vi.fn();
    listen((incoming) => {
      incoming.preventDefault();
      readNewChatIntent(incoming).onDraftKept?.();
    });
    dispatchNewChatIntent({ fillOnlyIfEmpty: true, onDraftKept });
    expect(onDraftKept).toHaveBeenCalledTimes(1);
  });
});

describe('which dock takes which intent', () => {
  const selection = { context: '__global__', agentSlug: 'a' };
  test.each([
    ['a plain open', {}, true],
    ['a start', { startWithDefault: true }, false],
    ['a selection', { selection }, false],
    ['a hand-off', { handoff: { kind: 'skills' as const } }, false],
    ['an unreadable selection', { selectionInvalid: true }, false],
  ])('a project-scoped dock and %s', (_name, intent, accepted) => {
    expect(dockAcceptsNewChatIntent(intent, true)).toBe(accepted);
  });
  test('the ambient dock takes every intent', () => {
    for (const intent of [
      {},
      { startWithDefault: true },
      { selection },
      { handoff: { kind: 'skills' as const } },
      { selectionInvalid: true },
    ])
      expect(dockAcceptsNewChatIntent(intent, false)).toBe(true);
  });
});

// Review MED-2: a selection that was sent but does not parse must not fall
// back to a default start.
describe('an unreadable selection is said, never started on defaults', () => {
  test.each([
    ['an empty Agent', { context: '__global__', agentSlug: '' }],
    ['an empty context', { context: '' }],
    [
      'an empty provider',
      {
        context: '__global__',
        model: { modelId: 'm', providerId: '', providerOptions: {} },
      },
    ],
    ['a model without options', { context: '__global__', model: {} }],
    ['not an object', 'station'],
  ])('%s', (_name, selection) => {
    const intent = readNewChatIntent(
      event({ startWithDefault: true, initialPrompt: 'Keep me', selection }),
    );
    expect(intent.selection).toBeUndefined();
    expect(intent.selectionInvalid).toBe(true);
    expect(intent.startWithDefault).toBe(false);
    expect(intent.initialPrompt).toBe('Keep me');
  });

  test('the memory hand-off opens the controls without starting', () => {
    const intent = readNewChatIntent(
      event({ handoff: { kind: 'memory' }, initialPrompt: 'My draft' }),
    );
    expect(intent.handoff).toEqual({ kind: 'memory' });
    expect(intent.startWithDefault).not.toBe(true);
  });
  test('a readable selection starts as sent', () => {
    const intent = readNewChatIntent(
      event({
        startWithDefault: true,
        selection: {
          context: 'station',
          agentSlug: 'codex',
          model: { modelId: 'm', providerOptions: { effort: 'high' } },
        },
      }),
    );
    expect(intent.selectionInvalid).toBeUndefined();
    expect(intent.startWithDefault).toBe(true);
    expect(intent.selection).toEqual({
      context: 'station',
      agentSlug: 'codex',
      model: { modelId: 'm', providerOptions: { effort: 'high' } },
    });
  });

  test('the close callback is told how the request ended', () => {
    const onClosed = vi.fn();
    readNewChatIntent(event({ onClosed })).onClosed?.('started');
    expect(onClosed).toHaveBeenCalledWith('started', undefined);
    readNewChatIntent(event({ onClosed })).onClosed?.('dismissed', 'Edited');
    expect(onClosed).toHaveBeenLastCalledWith('dismissed', 'Edited');
  });
});

describe('files sent with a start', () => {
  test('travel with the intent the dock reads', () => {
    const file = new File(['notes'], 'notes.txt', { type: 'text/plain' });
    expect(
      readNewChatIntent(event({ initialPrompt: 'x', initialFiles: [file] }))
        .initialFiles,
    ).toEqual([file]);
  });

  test('anything that is not a file is dropped, and none means none', () => {
    const file = new File(['a'], 'a.txt');
    expect(
      readNewChatIntent(event({ initialFiles: ['a.txt', { name: 'b' }, file] }))
        .initialFiles,
    ).toEqual([file]);
    expect(readNewChatIntent(event({ initialFiles: [] }))).not.toHaveProperty(
      'initialFiles',
    );
    expect(readNewChatIntent(event({ initialFiles: 'x' }))).not.toHaveProperty(
      'initialFiles',
    );
  });
});

describe('the Permissions pick rides the selection', () => {
  test('a pick is read with the selection', () => {
    expect(
      readNewChatIntent(
        event({ selection: { context: 'alpha', approvalMode: 'never' } }),
      ).selection,
    ).toEqual({ context: 'alpha', approvalMode: 'never' });
  });
  test('an unknown pick refuses the whole selection, never a default start', () => {
    const intent = readNewChatIntent(
      event({
        startWithDefault: true,
        selection: { context: 'alpha', approvalMode: 'everything' },
      }),
    );
    expect(intent.selection).toBeUndefined();
    expect(intent.selectionInvalid).toBe(true);
    expect(intent.startWithDefault).toBe(false);
  });
});

describe('a start held for a sign-in carries what it was bound to', () => {
  const binding = {
    stationKey: stationIdentityKey({ apiBase: 'http://a', authorityKey: 'k' }),
    station: 'current',
    connectionId: 'claude',
    agentSlug: 'claude',
    account: 'default' as const,
  };
  const seen = {
    stationKey: binding.stationKey,
    station: 'current',
    connectionId: 'claude',
    agentSlug: 'claude',
  };

  test('is read whole, with the callback that reports who decided it', () => {
    const decided = vi.fn();
    const intent = readNewChatIntent(
      event({ startWithDefault: true, binding, onBoundStart: decided }),
    );
    expect(intent.binding).toEqual(binding);
    expect(intent.startWithDefault).toBe(true);
    intent.onBoundStart?.('verified');
    expect(decided).toHaveBeenCalledWith('verified');
  });

  test('a binding that does not parse is refused whole: no automatic start', () => {
    const intent = readNewChatIntent(
      event({
        startWithDefault: true,
        binding: { ...binding, account: 'work' },
      }),
    );
    expect(intent.binding).toBeUndefined();
    expect(intent.bindingInvalid).toBe(true);
    expect(intent.startWithDefault).toBe(false);
  });

  test('matches only when the Station, Agent, connection and place all match', () => {
    expect(startBindingRefusal(binding, seen)).toBeUndefined();
    expect(
      startBindingRefusal(binding, { ...seen, stationKey: 'other' }),
    ).toMatch(/different Station than the one you signed in on/);
    expect(
      startBindingRefusal(binding, { ...seen, agentSlug: 'codex' }),
    ).toMatch(/not the one this would start/);
    expect(
      startBindingRefusal(binding, { ...seen, connectionId: 'other' }),
    ).toMatch(/different connection/);
    expect(startBindingRefusal(binding, { ...seen, station: 'env-2' })).toMatch(
      /different Station$/,
    );
    // What the owner cannot see yet is a mismatch, never "probably the same".
    expect(
      startBindingRefusal(binding, { ...seen, connectionId: undefined }),
    ).toMatch(/different connection/);
  });

  test('the Station is its address and credential, not the relative word "current"', () => {
    expect(
      stationIdentityKey({ apiBase: 'http://a', authorityKey: 'k1' }),
    ).not.toBe(stationIdentityKey({ apiBase: 'http://a', authorityKey: 'k2' }));
    expect(
      stationIdentityKey({ apiBase: 'http://a', authorityKey: 'k' }),
    ).not.toBe(stationIdentityKey({ apiBase: 'http://b', authorityKey: 'k' }));
  });

  test('a dock on another Station takes the draft but not the start, and tells the sender it refused', () => {
    const decided = vi.fn();
    const bound = {
      initialPrompt: 'hello',
      startWithDefault: true,
      selection: { context: '__global__', agentSlug: 'claude' },
      binding,
      onBoundStart: decided,
    };
    const admitted = admitBoundNewChatIntent(
      bound,
      stationIdentityKey({ apiBase: 'http://a', authorityKey: 'other' }),
    );
    expect(admitted.startWithDefault).toBe(false);
    expect(admitted.binding).toBeUndefined();
    expect(admitted.initialPrompt).toBe('hello');
    expect(admitted.startRefusal).toMatch(/different Station/);
    expect(decided).toHaveBeenCalledExactlyOnceWith('refused');

    // The same Station: the intent goes through unchanged, and nothing is decided yet.
    const again = vi.fn();
    const same = admitBoundNewChatIntent(
      { ...bound, onBoundStart: again },
      binding.stationKey,
    );
    expect(same.startWithDefault).toBe(true);
    expect(same.binding).toEqual(binding);
    expect(again).not.toHaveBeenCalled();
    // A dock with no Station at all refuses too.
    expect(
      admitBoundNewChatIntent({ ...bound, onBoundStart: vi.fn() }, undefined)
        .startRefusal,
    ).toBeTruthy();
  });
});
