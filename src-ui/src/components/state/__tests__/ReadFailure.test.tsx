/**
 * @vitest-environment jsdom
 */

import { onlineManager } from '@tanstack/react-query';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { HeldReadNote } from '../AttachedNotice';
import { ReadFailure } from '../ReadFailure';

const failure = {
  retrying: false,
  retryable: true,
  detail: undefined,
  held: false,
};

describe('ReadFailure', () => {
  test('says "Couldn\'t load {thing}" with one ghost Retry', () => {
    const onRetry = vi.fn();
    render(
      <ReadFailure thing="projects" failure={failure} onRetry={onRetry} />,
    );
    expect(screen.getByRole('alert').textContent).toContain(
      "Couldn't load projects",
    );
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  test('always says "Couldn\'t load {thing}", even for a failure that carries held rows: held rows are the held note\'s', () => {
    // A hook result that still marks the read as held reads the same: the
    // failure row has one title, and rows held from an earlier answer say so
    // with `HeldReadNote`, never with this row.
    render(
      <ReadFailure
        thing="run history"
        failure={{ ...failure, held: true } as typeof failure}
        onRetry={vi.fn()}
      />,
    );
    expect(screen.getByText("Couldn't load run history")).toBeTruthy();
    expect(screen.queryByText(/couldn.t refresh/i)).toBeNull();
  });

  test('offers no Retry when retrying cannot help', () => {
    render(
      <ReadFailure
        thing="this request"
        failure={{ ...failure, retryable: false }}
        onRetry={vi.fn()}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  });

  test('a pending re-check disables Retry rather than offering a dead button', () => {
    render(
      <ReadFailure
        thing="projects"
        failure={{ ...failure, retrying: true }}
        onRetry={vi.fn()}
      />,
    );
    const retry = screen.getByRole('button', { name: 'Retry' });
    expect(retry.hasAttribute('disabled')).toBe(true);
    expect(retry.getAttribute('aria-busy')).toBe('true');
  });
});

describe('HeldReadNote', () => {
  // The note names the time alone only on the day it was held; the clock is
  // pinned to that evening so the test does not depend on the day it runs.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 5, 18, 0));
  });
  afterEach(() => {
    vi.useRealTimers();
    act(() => onlineManager.setOnline(true));
  });
  const at = new Date(2026, 11, 5, 16, 52).getTime();

  test('says nothing while the held rows are fresh and online', () => {
    const { container } = render(<HeldReadNote since={at} />);
    expect(container.textContent).toBe('');
  });

  test('a failed refresh says "From {time}" with Refresh', () => {
    const onRefresh = vi.fn();
    render(<HeldReadNote since={at} failed onRefresh={onRefresh} />);
    expect(screen.getByRole('status').textContent).toContain('From 4:52');
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(onRefresh).toHaveBeenCalledOnce();
  });

  test('offline it says "Offline · from {time}" and offers no Refresh', () => {
    act(() => onlineManager.setOnline(false));
    render(<HeldReadNote since={at} failed onRefresh={vi.fn()} />);
    expect(screen.getByRole('status').textContent).toContain(
      'Offline · from 4:52',
    );
    expect(screen.queryByRole('button', { name: 'Refresh' })).toBeNull();
  });

  test('a held row reads by shape: a clock when held, a different mark when offline', () => {
    const shape = () => {
      const slot = screen
        .getByRole('status')
        .querySelector('.held-read-note__glyph');
      expect(slot, 'the note draws no mark').not.toBeNull();
      expect(slot?.getAttribute('aria-hidden')).toBe('true');
      return slot?.querySelector('path')?.getAttribute('d');
    };

    const held = render(<HeldReadNote since={at} failed onRefresh={vi.fn()} />);
    const clock = shape();
    expect(clock).toBeTruthy();
    held.unmount();

    act(() => onlineManager.setOnline(false));
    render(<HeldReadNote since={at} failed />);
    const offline = shape();
    expect(offline).toBeTruthy();
    expect(offline).not.toBe(clock);
  });

  test('offline with nothing held still draws the offline mark, and no time', () => {
    act(() => onlineManager.setOnline(false));
    render(<HeldReadNote since={0} />);
    expect(screen.getByRole('status').textContent).toBe('Offline');
    expect(
      screen.getByRole('status').querySelector('.held-read-note__glyph svg'),
    ).not.toBeNull();
  });
});
