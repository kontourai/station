/**
 * @vitest-environment jsdom
 */

import { onlineManager } from '@tanstack/react-query';
import { act, render } from '@testing-library/react';
import { afterEach, describe, expect, test } from 'vitest';
import { ListRefreshStatus } from '../ListRefresh';

const status = (container: HTMLElement) =>
  container.querySelector<HTMLElement>('.list-refresh__status')!;

afterEach(() => onlineManager.setOnline(true));

describe('ListRefreshStatus says what a refresh is doing, never that it failed', () => {
  test('refreshing and done read in words', () => {
    const { container, rerender } = render(
      <ListRefreshStatus phase="refreshing" activity="Refreshing tasks…" />,
    );
    expect(status(container).textContent).toBe('Refreshing tasks…');
    rerender(<ListRefreshStatus phase="done" activity="Refreshing tasks…" />);
    expect(status(container).textContent).toBe('Updated');
  });

  test('a failed refresh leaves the header empty: the list says it', () => {
    const { container } = render(
      <ListRefreshStatus phase="failed" activity="Refreshing tasks…" />,
    );
    expect(status(container).textContent).toBe('');
    expect(container.querySelector('.list-refresh__pill')).toBeNull();
  });

  test('offline leaves the header empty, whatever the phase', async () => {
    await act(async () => onlineManager.setOnline(false));
    for (const phase of ['refreshing', 'failed'] as const) {
      const { container, unmount } = render(
        <ListRefreshStatus phase={phase} activity="Refreshing tasks…" />,
      );
      expect(status(container).textContent).not.toMatch(
        /waiting for connection|couldn.t refresh|offline/i,
      );
      unmount();
    }
  });

  test('compact="phone" keeps the words on a wide screen and is the glyph alone on a phone', () => {
    const matchMedia = window.matchMedia;
    const mediaAnswer = (matches: boolean) =>
      ((query: string) => ({
        matches,
        media: query,
        onchange: null,
        addListener() {},
        removeListener() {},
        addEventListener() {},
        removeEventListener() {},
        dispatchEvent: () => false,
      })) as unknown as typeof window.matchMedia;
    try {
      for (const phone of [false, true]) {
        window.matchMedia = mediaAnswer(phone);
        const { container, unmount } = render(
          <ListRefreshStatus
            compact="phone"
            phase="refreshing"
            activity="Refreshing recent work…"
          />,
        );
        const pill = container.querySelector<HTMLElement>(
          '.list-refresh__pill',
        )!;
        const words = pill.querySelector(':scope > span:last-child')!;
        // The words are always there for screen readers.
        expect(pill.textContent).toBe('Refreshing recent work…');
        // On a phone they are hidden, so the title beside them keeps its
        // line; on a wide screen they show.
        expect(words.classList.contains('sr-only')).toBe(phone);
        expect(pill.getAttribute('title')).toBe(
          phone ? 'Refreshing recent work…' : null,
        );
        unmount();
      }
    } finally {
      window.matchMedia = matchMedia;
    }
  });

  test('compact is the glyph alone, with the words kept for screen readers and the tooltip', () => {
    const { container } = render(
      <ListRefreshStatus
        compact
        phase="refreshing"
        activity="Refreshing chats…"
      />,
    );
    const pill = container.querySelector<HTMLElement>('.list-refresh__pill')!;
    expect(pill.getAttribute('title')).toBe('Refreshing chats…');
    expect(pill.textContent).toBe('Refreshing chats…');
    // Every text node sits in the screen-reader-only span.
    const words = pill.querySelectorAll('span:not(.live-status-glyph *)');
    const text = [...words].filter(
      (element) => element.textContent && element.children.length === 0,
    );
    expect(text).toHaveLength(1);
    expect(text[0].classList.contains('sr-only')).toBe(true);
    // The live region stays, so the change is announced.
    expect(status(container).getAttribute('aria-live')).toBe('polite');
  });

  test('without compact the words are visible', () => {
    const { container } = render(
      <ListRefreshStatus phase="done" activity="Refreshing chats…" />,
    );
    expect(container.querySelector('.sr-only')).toBeNull();
    expect(
      container.querySelector('.list-refresh__pill')?.getAttribute('title'),
    ).toBeNull();
  });
});
