// @vitest-environment jsdom

import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { ComposerMentionChips } from '../ComposerMentionChips';
import {
  mentionToken,
  parseComposerTokens,
  sessionReferenceToken,
} from '../composer-mentions';

const navigation = vi.hoisted(() => ({ navigate: vi.fn() }));
const openChats = vi.hoisted(() => ({
  snapshot: {} as Record<string, { conversationId?: string }>,
  focus: vi.fn(),
}));

vi.mock('../../../contexts/navigation-store', () => ({
  navigationStore: { navigate: navigation.navigate },
}));
vi.mock('../../../contexts/open-chats-store', () => ({
  openChatsStore: {
    getSnapshot: () => openChats.snapshot,
    focus: openChats.focus,
  },
}));

const longTitle =
  'Quarterly release planning with the platform and design teams, part two';
const reference = sessionReferenceToken({
  label: longTitle,
  conversationId: 'conversation/a b',
  projectSlug: 'station',
  authority: 'authority-1',
});
const file = mentionToken({
  label: 'a.ts',
  path: 'src/a.ts',
  workspace: '/repo',
  authority: 'authority-1',
  type: 'file',
});

function renderChips(value: string) {
  const onChange = vi.fn();
  const onFocusInput = vi.fn();
  render(
    <ComposerMentionChips
      value={value}
      onChange={onChange}
      onFocusInput={onFocusInput}
      tokens={parseComposerTokens(value)}
    />,
  );
  return { onChange, onFocusInput };
}

beforeEach(() => {
  navigation.navigate.mockReset();
  openChats.focus.mockReset();
  openChats.snapshot = {};
});

describe('ComposerMentionChips (#6606)', () => {
  test('tapping a chat chip opens that chat and keeps the reference', () => {
    const value = `see ${reference} now`;
    const { onChange } = renderChips(value);

    const open = screen.getByRole('link', { name: `Open chat ${longTitle}` });
    expect(open.getAttribute('href')).toBe(
      '/?surface=chat&session=conversation%2Fa%20b',
    );
    // The full name is the chip's visible text, not only a tooltip.
    expect(open.textContent).toContain(longTitle);
    expect(open.textContent).toContain('↗');
    fireEvent.click(open);
    expect(navigation.navigate).toHaveBeenCalledWith(
      '/?surface=chat&session=conversation%2Fa%20b',
    );
    expect(onChange).not.toHaveBeenCalled();
  });

  test('a chat already open in this tab is focused instead of navigated to', () => {
    openChats.snapshot = { 'thread-1': { conversationId: 'conversation/a b' } };
    renderChips(reference);
    fireEvent.click(
      screen.getByRole('link', { name: `Open chat ${longTitle}` }),
    );
    expect(openChats.focus).toHaveBeenCalledWith({
      sessionId: 'conversation/a b',
    });
    expect(navigation.navigate).not.toHaveBeenCalled();
  });

  test('the separate × removes only that reference and returns focus to the draft', () => {
    const value = `see ${reference} and ${file} now`;
    const { onChange, onFocusInput } = renderChips(value);

    fireEvent.click(
      screen.getByRole('button', { name: `Remove chat ${longTitle}` }),
    );
    expect(onChange).toHaveBeenCalledWith(`see  and ${file} now`);
    expect(onFocusInput).toHaveBeenCalled();
    expect(navigation.navigate).not.toHaveBeenCalled();
  });

  test('a file chip still removes its mention when tapped', () => {
    const { onChange } = renderChips(`${file} x`);
    fireEvent.click(
      screen.getByRole('button', { name: 'Remove file mention src/a.ts' }),
    );
    expect(onChange).toHaveBeenCalledWith(' x');
    expect(screen.queryByRole('link')).toBeNull();
  });
});
