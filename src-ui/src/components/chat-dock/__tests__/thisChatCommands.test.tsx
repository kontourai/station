/** @vitest-environment jsdom */

/**
 * ⌘K's This chat rows run only for the chat and authority that published
 * them, and a disabled row never runs (lane O, O-SQ3 items 3 and 4).
 */

import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import {
  type ChatCommandIdentity,
  readThisChatCommands,
  runThisChatCommand,
  subscribeThisChatCommands,
  usePublishThisChatCommands,
} from '../thisChatCommands';

afterEach(cleanup);

function publish(key: string, isCurrent = () => true) {
  const rename = vi.fn();
  const summary = vi.fn();
  const rows = [
    { key: 'rename', label: 'Rename', onSelect: rename },
    { key: 'summary', label: 'Add summary', disabled: true, onSelect: summary },
  ];
  const identity: ChatCommandIdentity = {
    key,
    isCurrent,
    trigger: () => document.body,
  };
  const view = renderHook<void, { id?: ChatCommandIdentity }>(
    ({ id }) => usePublishThisChatCommands(id, rows),
    { initialProps: { id: identity } },
  );
  return { rename, summary, view };
}

test('a row runs for the chat and authority that published it', () => {
  const { rename } = publish('chat-a');
  runThisChatCommand('chat-a', 'rename');
  expect(rename).toHaveBeenCalledOnce();
});

test('a disabled row is listed and does not run', () => {
  const { summary } = publish('chat-a');
  expect(
    readThisChatCommands()?.rows.find((row) => row.key === 'summary')?.disabled,
  ).toBe(true);
  runThisChatCommand('chat-a', 'summary');
  expect(summary).not.toHaveBeenCalled();
});

test('a row captured from chat A does nothing once chat B publishes', () => {
  const first = publish('chat-a');
  first.view.unmount();
  const second = publish('chat-b');
  runThisChatCommand('chat-a', 'rename');
  expect(first.rename).not.toHaveBeenCalled();
  expect(second.rename).not.toHaveBeenCalled();
  expect(readThisChatCommands()?.identity.key).toBe('chat-b');
});

test('a row does not run after its authority lapses', () => {
  let current = true;
  const { rename } = publish('chat-a', () => current);
  current = false;
  runThisChatCommand('chat-a', 'rename');
  expect(rename).not.toHaveBeenCalled();
});

test('the group is absent with no focused chat', () => {
  const { view } = publish('chat-a');
  view.rerender({ id: undefined });
  expect(readThisChatCommands()).toBeNull();
});

test('a render that changes nothing shown republishes nothing, and a row runs its latest handler', () => {
  const listener = vi.fn();
  const unsubscribe = subscribeThisChatCommands(listener);
  const identity = (): ChatCommandIdentity => ({
    key: 'chat-a',
    isCurrent: () => true,
    trigger: () => document.body,
  });
  const handlers = [vi.fn(), vi.fn()];
  // Each render hands over new arrays, identities and closures, as the dock
  // does; only the second handler is the latest.
  const view = renderHook(
    ({ handler, label }: { handler: () => void; label: string }) =>
      usePublishThisChatCommands(identity(), [
        { key: 'rename', label, onSelect: handler },
      ]),
    { initialProps: { handler: handlers[0]!, label: 'Rename' } },
  );
  expect(listener).toHaveBeenCalledTimes(1);
  view.rerender({ handler: handlers[1]!, label: 'Rename' });
  expect(listener).toHaveBeenCalledTimes(1);
  runThisChatCommand('chat-a', 'rename');
  expect(handlers[0]).not.toHaveBeenCalled();
  expect(handlers[1]).toHaveBeenCalledOnce();
  view.rerender({ handler: handlers[1]!, label: 'Rename…' });
  expect(listener).toHaveBeenCalledTimes(3);
  expect(readThisChatCommands()?.rows[0]?.label).toBe('Rename…');
  unsubscribe();
});
