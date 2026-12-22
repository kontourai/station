import { getAssistantQuoteSource } from '@kontourai/station-sdk/quote-source';
import {
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useToast } from '../../contexts/ToastContext';
import { useCoarsePointer } from '../../hooks/useCoarsePointer';
import { useLocale } from '../../i18n/LocaleContext';
import {
  hasNativeCiteMenu,
  setNativeCiteAvailable,
  subscribeNativeCite,
} from '../../platform/native/cite-menu';
import {
  type CitationSource,
  MAX_CITATION_TEXT_CHARS,
  newCitationId,
  type SavedCitation,
  type TextQuoteSelector,
} from '../../utils/citation-model';
import { createTextQuoteSelector } from '../../utils/citations';
import { StationUiError } from '../../utils/StationUiError';
import { describeStationFailure } from '../../utils/stationFailure';
import { AnchoredMenu } from '../AnchoredMenu';
import { Button } from '../Button';
import { citationPillStore } from './CitationPill';
import {
  type CitableRegion,
  captureCitableSelection,
} from './citation-selection';
import { htmlReplySelectionStore } from './html-reply-selection';

interface Candidate {
  region: Omit<CitableRegion, 'element'>;
  selector: TextQuoteSelector;
  rect: DOMRect;
}

/** How the person asked to cite: the floating button, the touch pill or the OS menu. */
export type CiteVia = 'pointer' | 'touch' | 'native';

const GAP = 8;
/**
 * Below a touch selection, clear of the OS selection handles (Android's
 * drop about 22px under the text), so a tap meant for Cite cannot grab one.
 */
const TOUCH_HANDLE_GAP = 32;
const MARGIN = 8;
/** On touch, wait until the handles stop moving before offering Cite. */
const TOUCH_SETTLE_MS = 350;

function viewportBox() {
  const viewport = window.visualViewport;
  return viewport
    ? {
        top: viewport.offsetTop,
        left: viewport.offsetLeft,
        width: viewport.width,
        height: viewport.height,
      }
    : { top: 0, left: 0, width: window.innerWidth, height: window.innerHeight };
}

/**
 * Offers to cite text selected in the transcript.
 *
 * - With a mouse or trackpad, a small toolbar floats above the selection
 *   (below it when there is no room). Tab moves focus to it; Escape there
 *   dismisses it. On touch it prefers below, clear of the OS selection menu.
 * - In a native app whose OS selection menu has a "Cite" item, nothing is
 *   drawn: the menu item is enabled while the selection is citable.
 * - In a phone browser, the OS owns the menu beside the selection, so the
 *   offer is a pill above the composer (`CitationPill`), once the selection
 *   has settled.
 *
 * Answers are checked against the Station's copy before they are cited, so
 * the citation records which revision was quoted.
 */
export function CitationSelectionToolbar({
  container,
  sources,
  phoneOffers = false,
  onCite,
}: {
  container: RefObject<HTMLDivElement | null>;
  /**
   * Offer Cite in the native selection menu and the phone-browser pill
   * (Citations preview). Off, every device gets the floating button.
   */
  phoneOffers?: boolean;
  /** Which kinds of text can be cited; answers only unless the preview is on. */
  sources: readonly CitationSource[];
  onCite: (citation: SavedCitation, via: CiteVia) => void;
}) {
  const coarse = useCoarsePointer();
  const { message, textProps } = useLocale();
  // The label the native selection menu shows comes from the page, so it
  // follows the UI's language.
  const citeLabel = message('citation.cite');
  const citeLabelRef = useRef(citeLabel);
  citeLabelRef.current = citeLabel;
  const native = phoneOffers && hasNativeCiteMenu();
  const pillHost = useSyncExternalStore(
    citationPillStore.subscribe,
    citationPillStore.hasHost,
    () => false,
  );
  const mode: CiteVia = native
    ? 'native'
    : phoneOffers && coarse && pillHost
      ? 'touch'
      : 'pointer';
  const [candidate, setCandidate] = useState<Candidate | null>(null);
  const sourcesRef = useRef(sources);
  sourcesRef.current = sources;
  const touching = useRef(false);
  // The candidate a press on Cite started from. Tapping the pill collapses
  // the selection before the click arrives; the press keeps what was shown.
  const held = useRef<Candidate | null>(null);

  // When the page's own selection last changed: a visual reply's selection
  // reported after it is the one the person is looking at.
  const pageSelectionAt = useRef(0);
  const read = useCallback((): Candidate | null => {
    const viewport = container.current?.getBoundingClientRect();
    const visible = (rect: DOMRect) =>
      !viewport || (rect.bottom >= viewport.top && rect.top <= viewport.bottom);
    const html = sourcesRef.current.includes('html')
      ? htmlReplyCandidate(container.current)
      : null;
    if (html && html.at >= pageSelectionAt.current)
      return visible(html.candidate.rect) ? html.candidate : null;
    const captured = captureCitableSelection(
      window.getSelection(),
      container.current,
    );
    if (!captured.ok || !sourcesRef.current.includes(captured.region.source))
      return html && visible(html.candidate.rect) ? html.candidate : null;
    const rect = captured.range.getBoundingClientRect();
    if (!visible(rect)) return null;
    const { element: _element, ...region } = captured.region;
    return { region, selector: captured.selector, rect };
  }, [container]);

  useEffect(() => {
    let settle: number | undefined;
    const update = () => {
      window.clearTimeout(settle);
      if (held.current) return;
      if (mode === 'pointer') {
        setCandidate(read());
        return;
      }
      // Touch and native: hide while the handles move, offer once settled.
      setCandidate(null);
      if (mode === 'native')
        setNativeCiteAvailable(false, citeLabelRef.current);
      settle = window.setTimeout(() => {
        // A held finger keeps the pill away. Not the native menu: after a
        // selection-handle drag iOS WebKit delivers the touchstart but no
        // touchend or touchcancel, so waiting for the touch to end withdrew
        // Cite until the next tap. The OS hides its menu while a handle
        // moves, and every handle step is a selectionchange that restarts
        // this timer, so a settled selection is the signal there.
        if (touching.current && mode !== 'native') return;
        const next = read();
        setCandidate(next);
        if (mode === 'native')
          setNativeCiteAvailable(next !== null, citeLabelRef.current);
      }, TOUCH_SETTLE_MS);
    };
    const touchStart = () => {
      touching.current = true;
    };
    const touchEnd = () => {
      touching.current = false;
      update();
    };
    const pageSelectionChanged = () => {
      pageSelectionAt.current = Date.now();
      update();
    };
    const root = container.current;
    const stopHtml = htmlReplySelectionStore.subscribe(update);
    document.addEventListener('selectionchange', pageSelectionChanged);
    root?.addEventListener('scroll', update, { passive: true });
    document.addEventListener('touchstart', touchStart, { passive: true });
    document.addEventListener('touchend', touchEnd, { passive: true });
    document.addEventListener('touchcancel', touchEnd, { passive: true });
    window.visualViewport?.addEventListener('resize', update);
    return () => {
      window.clearTimeout(settle);
      stopHtml();
      document.removeEventListener('selectionchange', pageSelectionChanged);
      root?.removeEventListener('scroll', update);
      document.removeEventListener('touchstart', touchStart);
      document.removeEventListener('touchend', touchEnd);
      document.removeEventListener('touchcancel', touchEnd);
      window.visualViewport?.removeEventListener('resize', update);
      if (mode === 'native')
        setNativeCiteAvailable(false, citeLabelRef.current);
    };
  }, [container, mode, read]);

  // A language change while Cite is offered relabels the open menu.
  useEffect(() => {
    if (mode === 'native' && candidate) setNativeCiteAvailable(true, citeLabel);
  }, [mode, candidate, citeLabel]);

  const done = useCallback(() => {
    held.current = null;
    setCandidate(null);
    window.getSelection()?.removeAllRanges();
    htmlReplySelectionStore.clear();
  }, []);

  const cite = useCitationCapture(onCite, done);
  const run = cite.run;
  const press = useCallback(() => {
    held.current = candidate;
  }, [candidate]);
  const release = useCallback(() => {
    held.current = null;
  }, []);
  const activate = useCallback(() => {
    const target = held.current ?? candidate;
    if (!target) return;
    void run(target, mode).finally(release);
  }, [candidate, mode, run, release]);

  // The OS menu's Cite reads the live selection at the moment it is tapped.
  useEffect(() => {
    if (mode !== 'native') return;
    return subscribeNativeCite(() => {
      const current = read();
      if (current) void run(current, 'native');
    });
  }, [mode, read, run]);

  // The phone pill renders above the composer; this offers it what to do.
  useEffect(() => {
    if (mode !== 'touch' || !candidate) return;
    citationPillStore.offer({
      pending: cite.pending,
      disabled: !cite.available,
      press,
      release,
      activate,
    });
    return () => citationPillStore.offer(null);
  }, [mode, candidate, cite.pending, cite.available, press, release, activate]);

  if (mode !== 'pointer' || !candidate) return null;
  return (
    <FloatingCiteToolbar
      rect={candidate.rect}
      preferBelow={coarse}
      onDismiss={done}
    >
      <Button
        {...textProps}
        disabled={!cite.available}
        pending={cite.pending}
        pendingLabel={message('citation.pending')}
        onPointerDown={(event) => {
          event.preventDefault();
          press();
        }}
        onPointerCancel={release}
        onClick={activate}
      >
        {citeLabel}
      </Button>
    </FloatingCiteToolbar>
  );
}

/**
 * The visual reply selection as a candidate, when its reply sits in this
 * transcript inside a message. Its words came from the reply's sandboxed
 * page, so it cites the message as `html`, with no read-back.
 */
function htmlReplyCandidate(
  container: HTMLElement | null,
): { candidate: Candidate; at: number } | null {
  const selection = htmlReplySelectionStore.get();
  if (
    !selection?.frame.isConnected ||
    (container && !container.contains(selection.frame))
  )
    return null;
  const scope = selection.frame.closest<HTMLElement>('[data-citation-scope]');
  const messageId = scope?.dataset.citationScope;
  const sessionId = scope?.dataset.citationScopeSession;
  if (!messageId || !sessionId) return null;
  const context = `${selection.before}${selection.text}${selection.after}`;
  const selector = createTextQuoteSelector(
    context,
    selection.before.length,
    selection.before.length + selection.text.length,
  );
  if (!selector) return null;
  const turnId = scope.dataset.citationScopeTurn;
  return {
    candidate: {
      region: {
        source: 'html',
        messageId,
        sessionId,
        ...(turnId ? { turnId } : {}),
      },
      // The offset hint is meaningless outside the reply's page.
      selector: { ...selector, start: 0 },
      rect: selection.rect,
    },
    at: selection.at,
  };
}

function FloatingCiteToolbar({
  rect,
  preferBelow = false,
  onDismiss,
  children,
}: {
  rect: DOMRect;
  /**
   * Touch: Android's floating toolbar and the iOS edit menu sit above the
   * selection and cover anything Station draws there, so the first tap would
   * land on the OS menu. Below is clear; above remains the fallback.
   */
  preferBelow?: boolean;
  onDismiss: () => void;
  children: React.ReactNode;
}) {
  const { message } = useLocale();
  const ref = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{
    left: number;
    top: number;
  } | null>(null);
  const tabCaptured = useRef(false);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const box = viewportBox();
    const { width, height } = element.getBoundingClientRect();
    const above = rect.top - GAP - height;
    const below = rect.bottom + (preferBelow ? TOUCH_HANDLE_GAP : GAP);
    const aboveFits = above >= box.top + MARGIN;
    const belowFits = below + height <= box.top + box.height - MARGIN;
    const top =
      preferBelow && belowFits
        ? below
        : aboveFits
          ? above
          : belowFits
            ? below
            : box.top + MARGIN;
    const left = Math.max(
      box.left + MARGIN,
      Math.min(rect.left, box.left + box.width - width - MARGIN),
    );
    setPosition({ left, top });
  }, [rect, preferBelow]);
  // The first Tab after selecting moves to Cite, so the keyboard can reach it.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (
        !tabCaptured.current &&
        event.key === 'Tab' &&
        !event.shiftKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        !ref.current?.contains(document.activeElement)
      ) {
        event.preventDefault();
        tabCaptured.current = true;
        ref.current
          ?.querySelector<HTMLButtonElement>('button:not(:disabled)')
          ?.focus();
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, []);
  return (
    <AnchoredMenu
      role="group"
      label={message('citation.selectedText')}
      className="source-quote-selection"
      panelRef={ref}
      focusOnOpen={false}
      dismissOnOutsidePress={false}
      onClose={onDismiss}
      externalPosition
      style={{
        position: 'fixed',
        zIndex: 'var(--layer-surface-popover)',
        ...(position ?? { left: -9999, top: -9999, visibility: 'hidden' }),
      }}
    >
      {children}
    </AnchoredMenu>
  );
}

/**
 * Turns a candidate into a saved citation. An answer is read back from the
 * Station first: the citation records the revision it quoted, and a reply
 * cannot cite an answer this Station no longer lets the person read.
 */
function useCitationCapture(
  onCite: (citation: SavedCitation, via: CiteVia) => void,
  onDone: () => void,
) {
  const scope = useHostRequestAuthorityScope();
  const { showToast } = useToast();
  const [pending, setPending] = useState(false);
  const flight = useRef<AbortController | null>(null);
  useEffect(() => () => flight.current?.abort(), []);
  const run = useCallback(
    async (candidate: Candidate, via: CiteVia) => {
      if (!scope?.isCurrent() || flight.current) return;
      const controller = new AbortController();
      flight.current = controller;
      setPending(true);
      try {
        let revision: string | undefined;
        const { region, selector } = candidate;
        if (region.source === 'answer') {
          if (!region.turnId)
            throw new StationUiError('This answer can’t be cited yet.');
          const source = await getAssistantQuoteSource(
            scope.apiBase,
            region.sessionId,
            region.turnId,
            { signal: controller.signal, requestScope: scope },
          );
          if (controller.signal.aborted || !scope.isCurrent()) return;
          if (source.messageId !== region.messageId)
            throw new StationUiError(
              'The answer changed. Select text from the current answer and try again.',
            );
          revision = source.revision;
        }
        if (selector.text.length > MAX_CITATION_TEXT_CHARS)
          throw new StationUiError('Select less text to cite.');
        onCite(
          {
            version: 2,
            kind: 'citation',
            id: newCitationId(),
            origin: scope.apiBase,
            source: region.source,
            sessionId: region.sessionId,
            ...(region.turnId ? { turnId: region.turnId } : {}),
            messageId: region.messageId,
            ...(region.toolCallId ? { toolCallId: region.toolCallId } : {}),
            ...(revision ? { revision } : {}),
            ...selector,
          },
          via,
        );
        onDone();
      } catch (cause) {
        if (!controller.signal.aborted)
          showToast(
            describeStationFailure(cause).body,
            undefined,
            undefined,
            undefined,
            'error',
          );
      } finally {
        if (flight.current === controller) {
          flight.current = null;
          setPending(false);
        }
      }
    },
    [scope, onCite, onDone, showToast],
  );
  return { run, pending, available: Boolean(scope?.isCurrent()) };
}
