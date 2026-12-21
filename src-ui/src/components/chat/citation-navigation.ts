import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { navigationStore } from '../../contexts/navigation-store';
import { useToast } from '../../contexts/ToastContext';
import type { LoadHistoryTurnResult } from '../../hooks/orchestration/useSessionEventWindow';
import { revealChatMessage } from '../../lib/chat-message-link';
import type { CitationSource, TextQuoteSelector } from '../../utils/citations';
import { resolveCitationRange } from './citation-selection';
import { useGuardedChatReveal } from './useGuardedChatReveal';

/** Where a citation came from, enough to show it again. */
export interface CitationTarget {
  source: CitationSource;
  sessionId: string;
  messageId: string;
  turnId?: string;
  toolCallId?: string;
  selector: TextQuoteSelector;
}

type PendingTarget = CitationTarget & { requestedAt: number };

let pending: PendingTarget | null = null;
const listeners = new Set<() => void>();

/** The citation a transcript should show next. One at a time; the newest wins. */
export const citationRevealStore = {
  get: (): PendingTarget | null => pending,
  request(target: CitationTarget): void {
    pending = { ...target, requestedAt: Date.now() };
    for (const listener of listeners) listener();
  },
  clear(target?: PendingTarget): void {
    if (target && pending !== target) return;
    pending = null;
    for (const listener of listeners) listener();
  },
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};

const HIGHLIGHT = 'station-citation';
const HIGHLIGHT_MS = 3200;
const GIVE_UP_MS = 15_000;

function regionFor(
  container: Element,
  target: CitationTarget,
): HTMLElement | null {
  const id = CSS.escape(target.messageId);
  if (target.source === 'tool' && target.toolCallId)
    return container.querySelector<HTMLElement>(
      `[data-citation-scope="${id}"] [data-citation-tool-call="${CSS.escape(target.toolCallId)}"]`,
    );
  // A visual reply's words are inside its sandboxed page: the reply itself
  // is what can be shown.
  if (target.source === 'html')
    return (
      container.querySelector<HTMLElement>(
        `[data-citation-scope="${id}"] [data-citation-html]`,
      ) ?? container.querySelector<HTMLElement>(`[data-citation-scope="${id}"]`)
    );
  return container.querySelector<HTMLElement>(
    `[data-citation-message="${id}"]`,
  );
}

function paint(range: Range | null, element: HTMLElement): () => void {
  const registry =
    typeof CSS !== 'undefined' && 'highlights' in CSS ? CSS.highlights : null;
  if (range && registry && typeof Highlight !== 'undefined') {
    registry.set(HIGHLIGHT, new Highlight(range));
    return () => registry.delete(HIGHLIGHT);
  }
  // Without the Highlight API, or when the words changed, the whole
  // message pulses instead.
  element.classList.add('citation-target');
  return () => element.classList.remove('citation-target');
}

function scrollIntoReadingPosition(container: HTMLElement, rect: DOMRect) {
  const viewport = container.getBoundingClientRect();
  const offset = Math.min(120, viewport.height / 3);
  if (rect.top >= viewport.top + offset / 2 && rect.bottom <= viewport.bottom)
    return;
  container.scrollBy({
    top: rect.top - viewport.top - offset,
    behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches
      ? 'auto'
      : 'smooth',
  });
}

/**
 * Shows the requested citation in this transcript: loads its turn when it
 * is not in the loaded window, waits for its message to render (a
 * virtualized row mounts after the message reveal scrolls to it), then
 * highlights the cited words. When the words changed since, the message is
 * shown and the person is told.
 */
export function useCitationReveal({
  container,
  hasMessage,
  loadTurn,
}: {
  container: React.RefObject<HTMLElement | null>;
  hasMessage: (messageId: string) => boolean;
  loadTurn?: (
    turnId: string,
    signal: AbortSignal,
  ) => Promise<LoadHistoryTurnResult | boolean>;
}) {
  const target = useSyncExternalStore(
    citationRevealStore.subscribe,
    citationRevealStore.get,
  );
  const { showToast } = useToast();
  const hasMessageRef = useRef(hasMessage);
  hasMessageRef.current = hasMessage;
  const loadTurnRef = useRef(loadTurn);
  loadTurnRef.current = loadTurn;
  // The highlight outlives the search that found it: finding the source
  // clears the request, and that must not erase what it just showed.
  const shown = useRef<(() => void) | null>(null);
  useEffect(() => () => shown.current?.(), []);
  useEffect(() => {
    const root = container.current;
    if (!target || !root) return;
    // A request no transcript took up in time (its chat never opened) must
    // not be picked up later by an unrelated one.
    if (Date.now() - target.requestedAt > GIVE_UP_MS) {
      citationRevealStore.clear(target);
      return;
    }
    let done = false;
    const controller = new AbortController();
    const timers: number[] = [];
    const finish = () => {
      done = true;
      observer.disconnect();
      citationRevealStore.clear(target);
    };
    const show = (element: HTMLElement, range: Range | null) => {
      shown.current?.();
      const unpaint = paint(range, element);
      const focusTimer = window.setTimeout(() => {
        scrollIntoReadingPosition(
          root,
          (range ?? element).getBoundingClientRect(),
        );
        if (!element.contains(document.activeElement))
          element.focus({ preventScroll: true });
      }, 60);
      const end = () => {
        window.clearTimeout(focusTimer);
        window.clearTimeout(fadeTimer);
        root.removeEventListener('pointerdown', end);
        unpaint();
        if (shown.current === end) shown.current = null;
      };
      const fadeTimer = window.setTimeout(end, HIGHLIGHT_MS);
      // Touching the transcript ends the highlight early.
      root.addEventListener('pointerdown', end, { once: true });
      shown.current = end;
    };
    const tryShow = () => {
      if (done) return;
      const element = regionFor(root, target);
      if (!element) return;
      const inPage = target.source !== 'html';
      const range = inPage
        ? resolveCitationRange(element, target.selector)
        : null;
      finish();
      show(element, range);
      if (inPage && !range)
        showToast(
          'The quoted text has changed. Showing the message it came from.',
          undefined,
          undefined,
          undefined,
          'info',
        );
    };
    const observer = new MutationObserver(tryShow);
    observer.observe(root, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    tryShow();
    if (!done && target.turnId && !hasMessageRef.current(target.messageId))
      void loadTurnRef.current?.(target.turnId, controller.signal).then(
        (found) => {
          if (!done && found !== true && found !== 'superseded') {
            finish();
            showToast(
              'That message isn’t in this chat’s history anymore.',
              undefined,
              undefined,
              undefined,
              'warning',
            );
          }
        },
        () => {
          if (!done && !controller.signal.aborted) {
            finish();
            showToast(
              "Couldn't load the message this quote came from.",
              undefined,
              undefined,
              undefined,
              'error',
            );
          }
        },
      );
    timers.push(
      window.setTimeout(
        () => {
          if (done) return;
          finish();
          showToast(
            'Couldn’t find the message this quote came from.',
            undefined,
            undefined,
            undefined,
            'warning',
          );
        },
        Math.max(0, target.requestedAt + GIVE_UP_MS - Date.now()),
      ),
    );
    return () => {
      done = true;
      observer.disconnect();
      controller.abort();
      for (const timer of timers) window.clearTimeout(timer);
    };
  }, [container, target, showToast]);
}

/**
 * Opens a citation's source: its chat (asking any pane with unsaved work
 * first), scrolled to the message, with the cited words highlighted.
 */
export function useOpenCitationSource(): (target: CitationTarget) => void {
  const scope = useHostRequestAuthorityScope();
  const revealChat = useGuardedChatReveal();
  return useCallback(
    (target: CitationTarget) => {
      if (!scope?.isCurrent()) return;
      const onScreen = document.querySelector(
        `[data-citation-scope="${CSS.escape(target.messageId)}"]`,
      );
      if (onScreen) {
        citationRevealStore.request(target);
        revealChatMessage(target.messageId);
        return;
      }
      revealChat({
        admit: () => scope.isCurrent(),
        open: () => {
          citationRevealStore.request(target);
          navigationStore.navigate(window.location.pathname, {
            chat: target.sessionId,
          });
        },
        after: () => revealChatMessage(target.messageId),
      });
    },
    [scope, revealChat],
  );
}
