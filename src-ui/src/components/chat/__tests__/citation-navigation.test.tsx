// @vitest-environment jsdom

import { act, render, waitFor } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, describe, expect, test, vi } from 'vitest';

const showToast = vi.hoisted(() => vi.fn());
vi.mock('../../../contexts/ToastContext', () => ({
  useToast: () => ({ showToast }),
}));

import { citationRevealStore, useCitationReveal } from '../citation-navigation';

const target = {
  source: 'answer' as const,
  sessionId: 'chat-1',
  messageId: 'answer-1',
  turnId: 'turn-1',
  selector: {
    text: 'retry the request',
    prefix: 'First, ',
    suffix: ' once.',
    start: 7,
  },
};

function Transcript({
  loaded,
  text = 'First, retry the request once.',
  loadTurn,
}: {
  loaded: boolean;
  text?: string;
  loadTurn?: (turnId: string, signal: AbortSignal) => Promise<boolean>;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useCitationReveal({ container: ref, hasMessage: () => loaded, loadTurn });
  return (
    <div ref={ref}>
      {loaded && (
        <div
          data-citation-source="answer"
          data-citation-message="answer-1"
          tabIndex={-1}
        >
          <p>{text}</p>
        </div>
      )}
    </div>
  );
}

// jsdom ranges cannot measure themselves; browsers' can.
Range.prototype.getBoundingClientRect = () =>
  ({
    top: 0,
    bottom: 10,
    left: 0,
    right: 10,
    width: 10,
    height: 10,
    x: 0,
    y: 0,
  }) as DOMRect;
Element.prototype.scrollBy = vi.fn();
window.matchMedia = ((query: string) => ({
  matches: false,
  media: query,
})) as typeof window.matchMedia;

afterEach(() => {
  citationRevealStore.clear();
  showToast.mockClear();
  vi.useRealTimers();
});

describe('useCitationReveal', () => {
  test('marks the source, keeps the mark after the request clears, and focuses the message', async () => {
    const view = render(<Transcript loaded />);
    act(() => citationRevealStore.request(target));
    const source = view.container.querySelector<HTMLElement>(
      '[data-citation-message]',
    )!;
    // jsdom has no Highlight API, so the message itself is marked.
    await waitFor(() =>
      expect(source.classList.contains('citation-target')).toBe(true),
    );
    expect(citationRevealStore.get()).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(source));
    expect(source.classList.contains('citation-target')).toBe(true);
    expect(showToast).not.toHaveBeenCalled();
  });

  test('says so when the quoted words changed, and still shows their message', async () => {
    const view = render(
      <Transcript loaded text="Entirely different words now." />,
    );
    act(() => citationRevealStore.request(target));
    const source = view.container.querySelector<HTMLElement>(
      '[data-citation-message]',
    )!;
    await waitFor(() =>
      expect(source.classList.contains('citation-target')).toBe(true),
    );
    expect(showToast).toHaveBeenCalledWith(
      'The quoted text has changed. Showing the message it came from.',
      undefined,
      undefined,
      undefined,
      'info',
    );
  });

  test('loads the turn of a message outside the loaded history, then shows it when it renders', async () => {
    const loadTurn = vi.fn(async () => true);
    const view = render(<Transcript loaded={false} loadTurn={loadTurn} />);
    act(() => citationRevealStore.request(target));
    expect(loadTurn).toHaveBeenCalledWith('turn-1', expect.any(AbortSignal));
    view.rerender(<Transcript loaded loadTurn={loadTurn} />);
    const source = view.container.querySelector<HTMLElement>(
      '[data-citation-message]',
    )!;
    await waitFor(() =>
      expect(source.classList.contains('citation-target')).toBe(true),
    );
  });

  test('a turn the history no longer has ends with a notice instead of waiting', async () => {
    const loadTurn = vi.fn(async () => false);
    render(<Transcript loaded={false} loadTurn={loadTurn} />);
    act(() => citationRevealStore.request(target));
    await waitFor(() =>
      expect(showToast).toHaveBeenCalledWith(
        'That message isn’t in this chat’s history anymore.',
        undefined,
        undefined,
        undefined,
        'warning',
      ),
    );
    expect(citationRevealStore.get()).toBeNull();
  });

  test('a request no transcript took up in time is dropped, not shown in the next chat', async () => {
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
    citationRevealStore.request(target);
    clock.mockReturnValue(now + 16_000);
    const view = render(<Transcript loaded />);
    await waitFor(() => expect(citationRevealStore.get()).toBeNull());
    const source = view.container.querySelector<HTMLElement>(
      '[data-citation-message]',
    )!;
    expect(source.classList.contains('citation-target')).toBe(false);
    clock.mockRestore();
  });

  test('a visual reply citation outlines the reply without claiming its words changed', async () => {
    const view = render(<Transcript loaded />);
    const scope = document.createElement('div');
    scope.dataset.citationScope = 'reply-1';
    const reply = document.createElement('span');
    reply.dataset.citationHtml = '';
    reply.tabIndex = -1;
    scope.appendChild(reply);
    view.container.firstElementChild!.appendChild(scope);
    act(() =>
      citationRevealStore.request({
        ...target,
        source: 'html',
        messageId: 'reply-1',
      }),
    );
    await waitFor(() =>
      expect(reply.classList.contains('citation-target')).toBe(true),
    );
    expect(showToast).not.toHaveBeenCalled();
  });
});
