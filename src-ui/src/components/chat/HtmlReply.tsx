import {
  HTML_REPLY_LIMITS,
  HTML_REPLY_THEME_KEYS,
  type HtmlReplyPage,
  type HtmlReplyTheme,
} from '@kontourai/station-contracts/html-reply';
import {
  buildHtmlReplyDocument,
  HTML_REPLY_SELECTION_TEXT_CHARS,
} from '@kontourai/station-shared/html-reply-document';
import { useEffect, useMemo, useRef, useState } from 'react';
import { observeRootTheme } from '../../lib/root-theme';
import { stageHtmlReplyDocument } from '../../platform/native/htmlReplyStagedDocument';
import { openNativeExternalLink } from '../../platform/openExternalLink';
import { Button } from '../Button';
import { Dialog } from '../Dialog';
import { isDistinctFrameOrigin } from '../mcp-ui/frameOrigin';
import { ConfirmModal } from '../modals/ConfirmModal';
import { htmlReplySelectionStore } from './html-reply-selection';
import './HtmlReply.css';

const TOKENS = [
  'bg',
  'text',
  'text-muted',
  'line',
  'action',
  'negative',
  'positive',
  'caution',
  'action',
  'active',
  'positive',
  'caution',
  'negative',
  'brand',
  'radius-md',
  'font-ui',
  'font-mono',
];

/** Station's theme as the page's tokens, read from the live root styles. */
function readThemeTokens(): HtmlReplyTheme {
  const computed = getComputedStyle(document.documentElement);
  const tokens: HtmlReplyTheme = {};
  HTML_REPLY_THEME_KEYS.forEach((key, index) => {
    tokens[key] = computed.getPropertyValue(`--k-${TOKENS[index]}`).trim();
  });
  return tokens;
}

/**
 * The theme as CSS for the opaque frame, whose inline scripts the app's own
 * CSP may refuse. A value that could break out of the rule is dropped.
 */
function themeStyle(tokens: HtmlReplyTheme, theme: 'light' | 'dark'): string {
  const declarations = Object.entries(tokens)
    .filter(
      ([, value]) =>
        typeof value === 'string' &&
        value.length > 0 &&
        value.length <= 256 &&
        !/[;{}<>\\]/.test(value),
    )
    .map(([key, value]) => `--${key}:${value};`)
    .join('');
  return `<style>:root{${declarations}color-scheme:${theme === 'light' ? 'light' : 'dark'}}</style>`;
}

/**
 * Shell-staged delivery for viewers that cannot reach the frame listener.
 * A scheme-served document is a real document: it does not inherit the app
 * CSP, so the page's inline scripts run where a srcdoc child of an
 * app-shell page (whose own CSP refuses inline scripts) would stay inert.
 * `null` while staging is pending or unavailable; the caller paints its
 * srcdoc child immediately either way and swaps the source when staging
 * resolves.
 */
function useStagedReplyDocument(document: string | null): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    setUrl(null);
    if (!document) return;
    let cancelled = false;
    stageHtmlReplyDocument(document)
      .then((staged) => {
        if (!cancelled && staged) setUrl(staged);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [document]);
  return url;
}

/**
 * Viewer primitive. Conversation publication/placement is a separate slice.
 * With a reachable frame origin the page loads through its proxy; without one
 * (#4821) it renders in an opaque-origin sandbox — staged on the shell's own
 * scheme where that shell offers staging (so the page's scripts run), and as
 * a srcdoc child of this document otherwise.
 */
export function HtmlReply({
  page,
  frameOrigin,
  theme,
  choiceHints = false,
  onHighlightChoice,
}: {
  page: HtmlReplyPage;
  frameOrigin: string;
  theme: 'light' | 'dark';
  choiceHints?: boolean;
  onHighlightChoice?: (choiceId: string) => void;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [ready, setReady] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [zoom, setZoom] = useState(1);
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  // A reply that goes away takes its offered selection with it.
  useEffect(() => {
    const element = frame.current;
    return () => {
      if (element) htmlReplySelectionStore.clear(element);
    };
  }, []);
  const [link, setLink] = useState<string | null>(null);
  const linksMuted = useRef(false);
  const [canOpenLink, setCanOpenLink] = useState(false);
  useEffect(() => {
    setCanOpenLink(false);
    if (!link) return;
    const timer = setTimeout(() => setCanOpenLink(true), 500);
    return () => clearTimeout(timer);
  }, [link]);
  const distinct =
    isDistinctFrameOrigin(frameOrigin) &&
    /^https?:$/.test(new URL(frameOrigin).protocol);
  const origin = distinct ? new URL(frameOrigin).origin : '';
  const [opaqueTokens, setOpaqueTokens] = useState<HtmlReplyTheme | null>(null);
  useEffect(() => {
    if (distinct) return;
    const update = () => setOpaqueTokens(readThemeTokens());
    update();
    return observeRootTheme(update);
  }, [distinct]);
  const opaqueDocument = useMemo(
    () =>
      distinct || !opaqueTokens
        ? null
        : buildHtmlReplyDocument(themeStyle(opaqueTokens, theme) + page.html),
    [distinct, opaqueTokens, theme, page.html],
  );
  const stagedUrl = useStagedReplyDocument(distinct ? null : opaqueDocument);
  // Ready only for the URL that actually loaded: a re-stage (new theme or
  // page) must not inherit the previous document's load.
  const [loadedStagedUrl, setLoadedStagedUrl] = useState<string | null>(null);
  const stagedReady = stagedUrl !== null && loadedStagedUrl === stagedUrl;
  useEffect(() => {
    // A selection inside the reply, offered to the transcript's Cite
    // toolbar. Only after the person has interacted with the page, and only
    // within the citation limits.
    const reportSelection = (data: Record<string, unknown>) => {
      const element = frame.current;
      if (!element) return;
      const { text, before, after, rect } = data;
      if (
        typeof text !== 'string' ||
        !text.trim() ||
        text.length > HTML_REPLY_SELECTION_TEXT_CHARS ||
        !navigator.userActivation?.hasBeenActive ||
        !rect ||
        typeof rect !== 'object'
      ) {
        htmlReplySelectionStore.clear(element);
        return;
      }
      const box = rect as Record<string, unknown>;
      const edges = [box.top, box.left, box.bottom, box.right];
      if (
        !edges.every(
          (edge) => typeof edge === 'number' && Number.isFinite(edge),
        )
      )
        return;
      const [top, left, bottom, right] = edges as number[];
      const outer = element.getBoundingClientRect();
      htmlReplySelectionStore.set({
        frame: element,
        text,
        before: typeof before === 'string' ? before.slice(-64) : '',
        after: typeof after === 'string' ? after.slice(0, 64) : '',
        rect: new DOMRect(
          outer.left + left * zoomRef.current,
          outer.top + top * zoomRef.current,
          (right - left) * zoomRef.current,
          (bottom - top) * zoomRef.current,
        ),
        at: Date.now(),
      });
    };
    const receive = (event: MessageEvent) => {
      if (
        event.source !== frame.current?.contentWindow ||
        // The opaque-origin sandbox reports its origin as "null".
        event.origin !== (distinct ? origin : 'null')
      )
        return;
      // Only the distinct-origin proxy loads the page by message.
      if (distinct && event.data?.type === 'html-reply-ready') setReady(origin);
      if (
        choiceHints &&
        event.data?.type === 'html-reply-highlight-choice' &&
        typeof event.data.choiceId === 'string' &&
        event.data.choiceId.length <= HTML_REPLY_LIMITS.choiceIdBytes
      )
        onHighlightChoice?.(event.data.choiceId);
      if (event.data?.type === 'html-reply-selection') {
        reportSelection(event.data);
        return;
      }
      if (
        event.data?.type === 'html-reply-link' &&
        navigator.userActivation?.isActive &&
        !linksMuted.current &&
        typeof event.data.url === 'string' &&
        event.data.url.length <= 2048
      ) {
        try {
          const url = new URL(event.data.url);
          if (url.protocol === 'https:' || url.protocol === 'http:')
            setLink((current) => current ?? url.href);
        } catch {}
      }
    };
    window.addEventListener('message', receive);
    return () => window.removeEventListener('message', receive);
  }, [choiceHints, distinct, onHighlightChoice, origin]);
  useEffect(() => {
    if (ready === origin)
      frame.current?.contentWindow?.postMessage(
        {
          type: 'html-reply-load',
          html: page.html,
          ...(choiceHints ? { choiceHints: true } : {}),
        },
        origin,
      );
  }, [ready, page.html, origin, choiceHints]);
  useEffect(() => {
    if (ready !== origin && !stagedReady) return;
    const update = () => {
      const target = frame.current?.contentWindow;
      if (!target) return;
      // A sandboxed frame's opaque origin cannot be named, so the staged
      // delivery targets '*'; the frame already authenticates this parent.
      target.postMessage(
        { type: 'html-reply-theme', tokens: readThemeTokens(), theme },
        distinct ? origin : '*',
      );
    };
    update();
    // Light/dark, palette (data-color-theme*), accent and branding changes.
    return observeRootTheme(update);
  }, [ready, origin, theme, stagedReady, distinct]);
  const viewer = (
    <span className="html-reply" data-citation-html="">
      <span className="html-reply__controls">
        <Button
          variant="ghost"
          onClick={() => setZoom((value) => Math.max(0.5, value - 0.25))}
          disabled={zoom <= 0.5}
          aria-label="Zoom out"
        >
          −
        </Button>
        <Button
          variant="ghost"
          onClick={() => setZoom(1)}
          aria-label="Reset zoom"
        >
          {Math.round(zoom * 100)}%
        </Button>
        <Button
          variant="ghost"
          onClick={() => setZoom((value) => Math.min(2, value + 0.25))}
          disabled={zoom >= 2}
          aria-label="Zoom in"
        >
          +
        </Button>
        {!expanded && (
          <Button
            variant="ghost"
            onClick={() => {
              setReady(null);
              setExpanded(true);
            }}
          >
            Expand
          </Button>
        )}
      </span>
      <span
        className="html-reply__viewport"
        style={{ height: expanded ? '70dvh' : page.height }}
      >
        {distinct ? (
          <iframe
            ref={frame}
            title="Visual reply"
            src={`${origin}/html-reply/frame`}
            sandbox="allow-scripts allow-same-origin"
            referrerPolicy="no-referrer"
            onLoad={() => {
              setReady(null);
              frame.current?.contentWindow?.postMessage(
                { type: 'html-reply-connect' },
                origin,
              );
            }}
            style={{
              width: `${100 / zoom}%`,
              height: `${100 / zoom}%`,
              transform: `scale(${zoom})`,
              transformOrigin: 'top left',
            }}
          />
        ) : opaqueDocument ? (
          <iframe
            ref={frame}
            title="Visual reply"
            // No allow-same-origin: an opaque origin cannot reach Station's.
            sandbox="allow-scripts"
            referrerPolicy="no-referrer"
            // Staging upgrades this frame from a srcdoc child (whose inline
            // scripts an app-shell CSP refuses) to a scheme-served document
            // whose own policy governs. Until it resolves, or on a host
            // without staging, the srcdoc child renders immediately.
            src={stagedUrl ?? undefined}
            srcDoc={stagedUrl ? undefined : opaqueDocument}
            onLoad={stagedUrl ? () => setLoadedStagedUrl(stagedUrl) : undefined}
            style={{
              width: `${100 / zoom}%`,
              height: `${100 / zoom}%`,
              transform: `scale(${zoom})`,
              transformOrigin: 'top left',
            }}
          />
        ) : null}
      </span>
    </span>
  );
  return (
    <>
      {expanded ? (
        <Dialog
          title="Visual reply"
          closeLabel="Close visual reply"
          onClose={() => {
            setReady(null);
            setExpanded(false);
          }}
          panelClassName="html-reply__dialog"
        >
          {viewer}
        </Dialog>
      ) : (
        viewer
      )}
      {link && (
        <ConfirmModal
          title="Open link from visual reply?"
          message={link}
          isOpen
          confirmLabel="Open link"
          confirmDisabled={!canOpenLink}
          onCancel={() => {
            linksMuted.current = true;
            setLink(null);
          }}
          onConfirm={() => {
            if (!canOpenLink) return;
            const url = link;
            setLink(null);
            void openNativeExternalLink(url).then((result) => {
              if (result === null)
                window.open(url, '_blank', 'noopener,noreferrer');
            });
          }}
        />
      )}
    </>
  );
}
