// @vitest-environment jsdom

import { act, fireEvent, render, screen } from '@testing-library/react';
import { createRef } from 'react';
import { describe, expect, test, vi } from 'vitest';
import { FileMentionAutocomplete } from '../FileMentionAutocomplete';

const mentionQuery = vi.hoisted(() => ({
  result: {
    data: {
      // Host-ranked and flat, as `/files/search` answers (#6603).
      entries: [
        { name: 'src', path: 'src', type: 'directory' as const },
        { name: 'other.ts', path: 'src/other.ts', type: 'file' as const },
        {
          name: 'ChatInputArea.tsx',
          path: 'src/ChatInputArea.tsx',
          type: 'file' as const,
        },
      ],
      partial: false,
    },
    isLoading: false,
    isError: false,
    isPlaceholderData: false,
  },
}));

vi.mock('@kontourai/station-sdk/coding-file-mentions-query', () => ({
  useCodingFileMentionCandidatesQuery: () => mentionQuery.result,
}));

describe('FileMentionAutocomplete', () => {
  test('filters the bounded project tree and supports pointer selection', () => {
    const onSelect = vi.fn();
    const keyboardController = createRef<
      ((key: 'ArrowDown' | 'ArrowUp' | 'Enter') => boolean) | null
    >();
    render(
      <FileMentionAutocomplete
        location={{ projectSlug: 'station', workingDir: '/repo/station' }}
        requestScope={{
          apiBase: 'http://station.test',
          authorityKey: 'owner',
          isCurrent: () => true,
        }}
        query="chatinput"
        listboxId="mention-files"
        keyboardController={keyboardController}
        onActiveDescendantChange={vi.fn()}
        onSelect={onSelect}
      />,
    );

    expect(screen.getAllByRole('option')).toHaveLength(1);
    fireEvent.click(screen.getByRole('option', { name: /ChatInputArea\.tsx/ }));
    expect(onSelect).toHaveBeenCalledWith(
      expect.objectContaining({ path: 'src/ChatInputArea.tsx', type: 'file' }),
    );
  });

  test('moves through results by keyboard and selects the active row', () => {
    const onSelect = vi.fn();
    const keyboardController = createRef<
      ((key: 'ArrowDown' | 'ArrowUp' | 'Enter') => boolean) | null
    >();
    render(
      <FileMentionAutocomplete
        location={{ projectSlug: 'station', workingDir: '/repo/station' }}
        requestScope={{
          apiBase: 'http://station.test',
          authorityKey: 'owner',
          isCurrent: () => true,
        }}
        query="src"
        listboxId="mention-files"
        keyboardController={keyboardController}
        onActiveDescendantChange={vi.fn()}
        onSelect={onSelect}
      />,
    );

    keyboardController.current?.('ArrowDown');
    keyboardController.current?.('Enter');
    expect(onSelect).toHaveBeenCalledWith(
      expect.objectContaining({ path: 'src/other.ts' }),
    );
  });

  test('describes every bounded partial result without inventing a scan count', () => {
    const ready = mentionQuery.result;
    mentionQuery.result = {
      ...ready,
      data: { ...ready.data, partial: true },
    };
    const keyboardController = createRef<
      ((key: 'ArrowDown' | 'ArrowUp' | 'Enter') => boolean) | null
    >();
    render(
      <FileMentionAutocomplete
        location={{ projectSlug: 'station', workingDir: '/repo/station' }}
        requestScope={{
          apiBase: 'http://station.test',
          authorityKey: 'owner',
          isCurrent: () => true,
        }}
        query="src"
        listboxId="mention-files"
        keyboardController={keyboardController}
        onActiveDescendantChange={vi.fn()}
        onSelect={vi.fn()}
      />,
    );

    expect(
      screen.getByText('Results are incomplete; refine the path'),
    ).toBeTruthy();
    expect(screen.queryByText(/5,000/)).toBeNull();
    mentionQuery.result = ready;
  });

  test('retains keyboard navigation while matching suggestions are loading', () => {
    const onSelect = vi.fn();
    const onActiveDescendantChange = vi.fn();
    const keyboardController = createRef<
      ((key: 'ArrowDown' | 'ArrowUp' | 'Enter') => boolean) | null
    >();
    const ready = mentionQuery.result;
    mentionQuery.result = {
      data: undefined,
      isLoading: true,
      isError: false,
    } as unknown as typeof ready;
    const view = render(
      <FileMentionAutocomplete
        location={{ projectSlug: 'station', workingDir: '/repo/station' }}
        requestScope={{
          apiBase: 'http://station.test',
          authorityKey: 'owner',
          isCurrent: () => true,
        }}
        query="src"
        listboxId="mention-files"
        keyboardController={keyboardController}
        onActiveDescendantChange={onActiveDescendantChange}
        onSelect={onSelect}
      />,
    );
    expect(onActiveDescendantChange).toHaveBeenLastCalledWith(undefined);
    keyboardController.current?.('ArrowDown');
    mentionQuery.result = ready;
    view.rerender(
      <FileMentionAutocomplete
        location={{ projectSlug: 'station', workingDir: '/repo/station' }}
        requestScope={{
          apiBase: 'http://station.test',
          authorityKey: 'owner',
          isCurrent: () => true,
        }}
        query="src"
        listboxId="mention-files"
        keyboardController={keyboardController}
        onActiveDescendantChange={onActiveDescendantChange}
        onSelect={onSelect}
      />,
    );
    expect(screen.getAllByRole('option')[1].getAttribute('aria-selected')).toBe(
      'true',
    );
    expect(onActiveDescendantChange).toHaveBeenLastCalledWith(
      'mention-files-option-1',
    );
    keyboardController.current?.('Enter');
    expect(onSelect).toHaveBeenCalledWith(
      expect.objectContaining({ path: 'src/other.ts' }),
    );
  });
  test('keeps the host order and shows its subsequence matches', () => {
    renderPicker('cia');
    // `cia` is no substring of the path; the host still ranks it.
    expect(
      screen.getAllByRole('option').map((option) => option.textContent),
    ).toEqual(['·src/ChatInputArea.tsx']);
  });

  test('keeps the previous results visible while the next query settles', () => {
    vi.useFakeTimers();
    try {
      const view = renderPicker('src');
      expect(screen.getAllByRole('option')).toHaveLength(3);
      view.rerender(pickerElement('src/o'));
      // Debounce pending: the held answer narrows instead of emptying.
      expect(
        screen.getAllByRole('option').map((option) => option.textContent),
      ).toEqual(['·src/other.ts']);
      expect(screen.getByText('Finding files…')).toBeTruthy();
      expect(screen.queryByText('Nothing found')).toBeNull();
      act(() => {
        vi.advanceTimersByTime(150);
      });
      expect(screen.queryByText('Finding files…')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  test('marks a held answer as updating while the lookup runs', () => {
    const ready = mentionQuery.result;
    mentionQuery.result = { ...ready, isPlaceholderData: true };
    try {
      renderPicker('src');
      expect(screen.getAllByRole('option')).toHaveLength(3);
      expect(screen.getByText('Finding files…')).toBeTruthy();
      expect(screen.queryByText('Nothing found')).toBeNull();
      expect(
        screen.queryByText('Results are incomplete; refine the path'),
      ).toBeNull();
    } finally {
      mentionQuery.result = ready;
    }
  });
});

function pickerElement(query: string) {
  return (
    <FileMentionAutocomplete
      location={{ projectSlug: 'station', workingDir: '/repo/station' }}
      requestScope={{
        apiBase: 'http://station.test',
        authorityKey: 'owner',
        isCurrent: () => true,
      }}
      query={query}
      listboxId="mention-files"
      keyboardController={createRef()}
      onActiveDescendantChange={vi.fn()}
      onSelect={vi.fn()}
    />
  );
}

function renderPicker(query: string) {
  return render(pickerElement(query));
}
