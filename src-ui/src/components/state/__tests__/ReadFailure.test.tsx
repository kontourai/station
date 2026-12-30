/**
 * @vitest-environment jsdom
 */

import { onlineManager } from '@tanstack/react-query';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { publishStationAnswers } from '../../../lib/stationOnline';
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
    act(() => {
      onlineManager.setOnline(true);
      publishStationAnswers(true);
    });
  });
  const at = new Date(2026, 11, 5, 16, 52).getTime();

  test('says nothing while the held rows are fresh and online', () => {
    const { container } = render(<HeldReadNote since={at} />);
    expect(container.textContent).toBe('');
  });

  const note = () => screen.queryByRole('status');
  const refresh = () => screen.queryByRole('button', { name: 'Refresh' });

  test('a failed refresh says "As of {time}" with Refresh', () => {
    const onRefresh = vi.fn();
    render(<HeldReadNote since={at} failed onRefresh={onRefresh} />);
    expect(note()?.textContent).toBe('As of 4:52 PM ·Refresh');
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(onRefresh).toHaveBeenCalledOnce();
  });

  test('without a network it says the time alone: no "Offline", no Refresh', () => {
    act(() => onlineManager.setOnline(false));
    render(<HeldReadNote since={at} failed onRefresh={vi.fn()} />);
    expect(note()?.textContent).toBe('As of 4:52 PM');
  });

  test('it says the same while the Station can’t be reached, and stops when it answers', () => {
    render(<HeldReadNote since={at} onRefresh={vi.fn()} />);
    expect(note()).toBeNull();
    act(() => publishStationAnswers(false));
    expect(note()?.textContent).toBe('As of 4:52 PM');
    act(() => publishStationAnswers(true));
    expect(note()).toBeNull();
  });

  test('a list that never loaded says nothing', () => {
    act(() => onlineManager.setOnline(false));
    render(<HeldReadNote since={0} />);
    expect(note()).toBeNull();
  });

  test('the time the note above says is not said again', () => {
    act(() => onlineManager.setOnline(false));
    const { rerender } = render(
      <HeldReadNote since={at + 20_000} above={{ since: at }} />,
    );
    expect(note()).toBeNull();
    rerender(<HeldReadNote since={at + 60_000} above={{ since: at }} />);
    expect(note()?.textContent).toBe('As of 4:53 PM');
    // The one above has no rows, so it says nothing.
    rerender(<HeldReadNote since={at} above={{ since: 0 }} />);
    expect(note()?.textContent).toBe('As of 4:52 PM');
  });

  test('its own failure is said even where the note above has the same time and is fresh', () => {
    const props = { since: at, failed: true, onRefresh: vi.fn() };
    const { rerender } = render(
      <HeldReadNote {...props} above={{ since: at }} />,
    );
    expect(refresh()).not.toBeNull();
    rerender(<HeldReadNote {...props} above={{ since: at, failed: true }} />);
    expect(note()).toBeNull();
  });
});
