/** @vitest-environment jsdom */

import { render } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { useKeyboardShortcut } from '../../hooks/useKeyboardShortcut';
import {
  type KeyboardShortcut,
  KeyboardShortcutsProvider,
  setShortcutContext,
} from '../KeyboardShortcutsContext';

function Chord({
  handler,
  id = 'test.chord',
  priority = 0,
  when,
}: {
  handler: () => void | boolean;
  id?: string;
  priority?: number;
  when?: KeyboardShortcut['when'];
}) {
  useKeyboardShortcut(
    id,
    'ArrowLeft',
    ['alt'],
    'Test chord',
    handler,
    true,
    priority,
    when,
  );
  return null;
}

function press() {
  const event = new KeyboardEvent('keydown', {
    key: 'ArrowLeft',
    altKey: true,
    bubbles: true,
    cancelable: true,
  });
  window.dispatchEvent(event);
  return event;
}

/**
 * A handler that returns `false` had nothing to do: the key stays the
 * browser's (Alt+← is its own Back), not silently swallowed.
 */
test('a declining handler leaves the key unprevented; a handling one consumes it', () => {
  const declined = vi.fn(() => false);
  const view = render(
    <KeyboardShortcutsProvider>
      <Chord handler={declined} />
    </KeyboardShortcutsProvider>,
  );
  expect(press().defaultPrevented).toBe(false);
  expect(declined).toHaveBeenCalledOnce();

  const handled = vi.fn();
  view.rerender(
    <KeyboardShortcutsProvider>
      <Chord handler={handled} />
    </KeyboardShortcutsProvider>,
  );
  expect(press().defaultPrevented).toBe(true);
  expect(handled).toHaveBeenCalledOnce();
  view.unmount();
});

test('a declined key is offered to the next matching registration', () => {
  const declined = vi.fn(() => false);
  const next = vi.fn();
  render(
    <KeyboardShortcutsProvider>
      <Chord id="test.first" priority={10} handler={declined} />
      <Chord id="test.second" priority={0} handler={next} />
    </KeyboardShortcutsProvider>,
  );
  const event = press();
  expect(declined).toHaveBeenCalledOnce();
  expect(next).toHaveBeenCalledOnce();
  expect(declined.mock.invocationCallOrder[0]).toBeLessThan(
    next.mock.invocationCallOrder[0]!,
  );
  expect(event.defaultPrevented).toBe(true);
});

test('unmatched typing does not scan the document for shortcut eligibility', () => {
  const handler = vi.fn();
  const view = render(
    <KeyboardShortcutsProvider>
      <Chord handler={handler} when={{ not: 'dialogOpen' }} />
      <textarea aria-label="Draft" />
    </KeyboardShortcutsProvider>,
  );
  const input = view.getByRole('textbox', { name: 'Draft' });
  const query = vi.spyOn(document, 'querySelector');
  try {
    for (const init of [
      { key: 'a' },
      { key: 'ArrowLeft' },
      { key: 'ArrowLeft', altKey: true, shiftKey: true },
    ]) {
      const event = new KeyboardEvent('keydown', {
        ...init,
        bubbles: true,
        cancelable: true,
      });
      input.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
    }
    expect(handler).not.toHaveBeenCalled();
    expect(query).not.toHaveBeenCalled();
    expect(press().defaultPrevented).toBe(true);
    expect(handler).toHaveBeenCalledOnce();
  } finally {
    query.mockRestore();
  }
});

test('matching chords observe current conditions and modal ownership on every press', () => {
  const handler = vi.fn();
  render(
    <KeyboardShortcutsProvider>
      <Chord handler={handler} when="composerFocused" />
    </KeyboardShortcutsProvider>,
  );
  const modal = document.createElement('div');
  modal.setAttribute('aria-modal', 'true');
  setShortcutContext('composerFocused', false);
  try {
    expect(press().defaultPrevented).toBe(false);
    expect(handler).not.toHaveBeenCalled();
    setShortcutContext('composerFocused', true);
    expect(press().defaultPrevented).toBe(true);
    expect(handler).toHaveBeenCalledOnce();
    document.body.append(modal);
    expect(press().defaultPrevented).toBe(false);
    expect(handler).toHaveBeenCalledOnce();
    modal.remove();
    expect(press().defaultPrevented).toBe(true);
    expect(handler).toHaveBeenCalledTimes(2);
    setShortcutContext('composerFocused', false);
    expect(press().defaultPrevented).toBe(false);
    expect(handler).toHaveBeenCalledTimes(2);
  } finally {
    modal.remove();
    setShortcutContext('composerFocused', false);
  }
});
