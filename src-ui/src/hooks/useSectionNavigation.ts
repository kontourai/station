import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { pageScroll } from '../app-shell/useScrollRestoration';
import { DIALOG_INDEXED_KEY } from '../components/dialog-history';
import {
  navigationStore,
  TRANSCRIPT_CHAT_FRAGMENT_SOURCE_INDEX_KEY,
} from '../contexts/navigation-store';
import { pushStationHistoryEntry } from '../contexts/station-history-bridge';
import { arrivedByTraversal } from '../lib/page-presses';
import {
  dropReturnIntent,
  dropReturnIntentUnlessAt,
  returnIntentHolds,
} from './sectionFocusIntent';

interface SectionNavigationOptions {
  queryKey?: string;
  legacyQueryKey?: string;
  sectionAliases?: Readonly<Record<string, string>>;
  /** A leaf reveal is consumed when someone intentionally chooses a section. */
  clearHighlightOnNavigate?: boolean;
  /** A section can scroll inside its own panel while the shell stays still. */
  scrollPanel?: () => HTMLElement | null | undefined;
  /** A panel may own the section anchor while its heading receives focus. */
  focusIdForSection?: (section: string) => string;
}

/** The section the address names, or null when it names none or a retired one. */
function namedSection(
  allowed: readonly string[],
  queryKey: string,
  legacyQueryKey?: string,
  aliases: Readonly<Record<string, string>> = {},
) {
  const params = new URLSearchParams(window.location.search);
  const value =
    params.get(queryKey) ??
    (legacyQueryKey ? params.get(legacyQueryKey) : null);
  const section = value ? (aliases[value] ?? value) : null;
  return section && allowed.includes(section) ? section : null;
}

function defaultFocusId(section: string) {
  return `section-${section}`;
}

/** Shows a page from `top` and moves the focus to it. */
function openSection(
  targetId: string,
  top: number | undefined,
  scrollPanel: SectionNavigationOptions['scrollPanel'],
) {
  let stopPanelRestore: (() => void) | undefined;
  const reveal = () => {
    const target = document.getElementById(targetId);
    if (!target) return false;
    // A background route must not scroll or take focus from an open dialog.
    if (
      [...document.querySelectorAll('[aria-modal="true"], dialog[open]')].some(
        (modal) => !modal.contains(target),
      )
    )
      return true;
    // A dialog is handing focus back to its visible opener on this very
    // return: leave it there.
    if (returnIntentHolds(window.location)) return true;
    if (top !== undefined) {
      const panel = scrollPanel?.();
      if (panel) stopPanelRestore = pageScroll.openPanelAt(panel, top);
      else pageScroll.openAt(top);
    }
    target.focus({ preventScroll: true });
    return true;
  };

  let observer: MutationObserver | undefined;
  let timer: number | undefined;
  const frame = window.requestAnimationFrame(() => {
    if (reveal()) return;

    const retainedObserver = new MutationObserver(() => {
      if (reveal()) retainedObserver.disconnect();
    });
    observer = retainedObserver;
    retainedObserver.observe(document.body, { childList: true, subtree: true });
    timer = window.setTimeout(() => observer?.disconnect(), 5_000);
  });
  return () => {
    stopPanelRestore?.();
    window.cancelAnimationFrame(frame);
    observer?.disconnect();
    if (timer !== undefined) window.clearTimeout(timer);
  };
}

/** Keeps bounded page-section navigation in a validated, shareable URL query. */
export function useSectionNavigation(
  allowedSections: readonly string[],
  fallbackSection = allowedSections[0] ?? '',
  options: SectionNavigationOptions = {},
) {
  const pathname = window.location.pathname;
  const queryKey = options.queryKey ?? 'section';
  const legacyQueryKey = options.legacyQueryKey;
  const aliasesKey = JSON.stringify(options.sectionAliases ?? {});
  const aliases = useMemo<Record<string, string>>(
    () => JSON.parse(aliasesKey),
    [aliasesKey],
  );
  const clearHighlightOnNavigate = options.clearHighlightOnNavigate ?? false;
  const scrollPanel = options.scrollPanel;
  const focusIdForSection = options.focusIdForSection ?? defaultFocusId;
  const allowedKey = allowedSections.join('\u0000');
  const allowed = useMemo(
    () => allowedKey.split('\u0000').filter(Boolean),
    [allowedKey],
  );
  const [activeSection, setActiveSection] = useState(
    () =>
      namedSection(allowed, queryKey, legacyQueryKey, aliases) ??
      fallbackSection,
  );
  // A retired section counts as none from the first render on. Taken for one,
  // it showed for a moment, and leaving it moved the focus.
  const [hasSection, setHasSection] = useState(
    () => namedSection(allowed, queryKey, legacyQueryKey, aliases) !== null,
  );
  const cancelFocusRef = useRef<(() => void) | undefined>(undefined);

  // The section this page last moved focus to. A history event that lands on
  // the same section (a dialog's own entry closing) changes nothing the reader
  // is looking at, so it must not pull focus off the control they just used.
  const focusedSectionRef = useRef<string | null>(null);

  // A page opens at its top. Only Back and Forward bring a person to where they
  // were. The shell handles returns from other routes except for nested panels.
  const pageRef = useRef<string | null>(null);
  const placeOf = useCallback(
    (page: string, traversal: boolean) => {
      const left = pageRef.current;
      pageRef.current = page;
      if (left === page) return undefined;
      if (left === null && traversal && !scrollPanel) return undefined;
      if (left !== null)
        pageScroll.keep(`${pathname}?${left}`, scrollPanel?.() ?? undefined);
      return traversal ? pageScroll.kept(`${pathname}?${page}`) : 0;
    },
    [pathname, scrollPanel],
  );

  const syncFromLocation = useCallback(
    (event?: Event) => {
      // Back or Forward to anywhere but the announced return ends its intent.
      if (event?.type === 'popstate') dropReturnIntentUnlessAt(window.location);
      // Navigation dispatches popstate before the outgoing page unmounts.
      // Only the destination can validate its own section names.
      if (window.location.pathname !== pathname) {
        const panel = scrollPanel?.();
        if (panel && pageRef.current) {
          pageScroll.keep(`${pathname}?${pageRef.current}`, panel);
        }
        cancelFocusRef.current?.();
        return;
      }
      const params = new URLSearchParams(window.location.search);
      const requested =
        params.get(queryKey) ??
        (legacyQueryKey ? params.get(legacyQueryKey) : null);
      const named = namedSection(allowed, queryKey, legacyQueryKey, aliases);
      const next = named ?? fallbackSection;

      const hasHighlight = params.has('highlight');
      if (requested && !named) {
        const url = new URL(window.location.href);
        url.searchParams.delete(queryKey);
        if (legacyQueryKey) url.searchParams.delete(legacyQueryKey);
        window.history.replaceState(window.history.state, '', url);
      } else if (
        requested &&
        ((legacyQueryKey && params.has(legacyQueryKey)) || aliases[requested])
      ) {
        // Fold published section aliases into the current destination without
        // adding a Back entry or disturbing other query parameters.
        const url = new URL(window.location.href);
        url.searchParams.set(queryKey, next);
        if (legacyQueryKey) url.searchParams.delete(legacyQueryKey);
        window.history.replaceState(window.history.state, '', url);
      }

      const page = named ?? '';
      const top = placeOf(page, event ? event.isTrusted : arrivedByTraversal());
      setActiveSection(next);
      setHasSection(page !== '');
      // The phone list and General share a fallback section but are different pages.
      const sameDestination =
        event?.type === 'popstate' && focusedSectionRef.current === page;
      if (sameDestination) return;
      cancelFocusRef.current?.();
      // A catalog leaf owns focus for `highlight`; section focus must never
      // race it and steal the final destination.
      const moveFocus = page && !hasHighlight;
      cancelFocusRef.current = moveFocus
        ? openSection(focusIdForSection(next), top, scrollPanel)
        : undefined;
      if (moveFocus) focusedSectionRef.current = next;
      else {
        // The list of pages takes no focus. For a link to a field this ends a
        // restore that still waits, before the field is brought into view.
        if (!page) focusedSectionRef.current = null;
        if (top !== undefined) pageScroll.openAt(top);
      }
    },
    [
      aliases,
      allowed,
      fallbackSection,
      legacyQueryKey,
      pathname,
      queryKey,
      focusIdForSection,
      placeOf,
      scrollPanel,
    ],
  );

  useEffect(() => {
    syncFromLocation();
    window.addEventListener('popstate', syncFromLocation);
    return () => {
      window.removeEventListener('popstate', syncFromLocation);
      cancelFocusRef.current?.();
    };
  }, [syncFromLocation]);

  const hrefForSection = useCallback(
    (section: string) => {
      const url = new URL(window.location.href);
      if (section) url.searchParams.set(queryKey, section);
      else url.searchParams.delete(queryKey);
      if (legacyQueryKey) url.searchParams.delete(legacyQueryKey);
      if (clearHighlightOnNavigate) url.searchParams.delete('highlight');
      return `${url.pathname}${url.search}${url.hash}`;
    },
    [clearHighlightOnNavigate, legacyQueryKey, queryKey],
  );

  const navigateToSection = useCallback(
    (section: string) => {
      if (section && !allowed.includes(section)) return;
      // A person choosing a section is ordinary navigation: it keeps its focus.
      dropReturnIntent();
      const url = new URL(window.location.href);
      if (section) url.searchParams.set(queryKey, section);
      else url.searchParams.delete(queryKey);
      if (legacyQueryKey) url.searchParams.delete(legacyQueryKey);
      if (clearHighlightOnNavigate) url.searchParams.delete('highlight');
      if (clearHighlightOnNavigate) {
        // Settings owns dirty drafts, so its same-page selections must traverse
        // the canonical writer (history index + unsaved guard) rather than
        // copying an opaque history state into pushState.
        navigationStore.navigate(`${url.pathname}${url.search}${url.hash}`, {
          highlight: null,
          ...(legacyQueryKey ? { [legacyQueryKey]: null } : {}),
        });
      } else {
        // This entry borrows its navigation index. Keep the dialog's stamps
        // for traversals, and drop the two fields that rely on a distinct index.
        const source = window.history.state;
        const {
          [DIALOG_INDEXED_KEY]: _indexed,
          [TRANSCRIPT_CHAT_FRAGMENT_SOURCE_INDEX_KEY]: _readerSourceIndex,
          ...state
        } = source ?? {};
        pushStationHistoryEntry(source == null ? null : state, url.toString());
        const top = placeOf(section, false);
        setActiveSection(section || fallbackSection);
        setHasSection(Boolean(section));
        cancelFocusRef.current?.();
        cancelFocusRef.current = section
          ? openSection(focusIdForSection(section), top, scrollPanel)
          : undefined;
        focusedSectionRef.current = section;
      }
    },
    [
      allowed,
      fallbackSection,
      clearHighlightOnNavigate,
      legacyQueryKey,
      queryKey,
      focusIdForSection,
      placeOf,
      scrollPanel,
    ],
  );

  return { activeSection, hasSection, hrefForSection, navigateToSection };
}
