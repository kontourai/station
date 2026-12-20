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
  const view = renderHook(
    ({ id }: { id?: ChatCommandIdentity }) =>
      usePublishThisChatCommands(id, rows),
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
