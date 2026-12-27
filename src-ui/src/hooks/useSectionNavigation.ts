import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { DIALOG_INDEXED_KEY } from '../components/dialog-history';
import {
  navigationStore,
  TRANSCRIPT_CHAT_FRAGMENT_SOURCE_INDEX_KEY,
} from '../contexts/navigation-store';
import { pushStationHistoryEntry } from '../contexts/station-history-bridge';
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
  /** Selected panels can take focus without scrolling the page chrome away. */
  scrollOnNavigate?: boolean;
  /** A panel may own the section anchor while its heading receives focus. */
  focusIdForSection?: (section: string) => string;
}

function currentSection(
  allowed: readonly string[],
  fallback: string,
  queryKey: string,
  legacyQueryKey?: string,
  aliases: Readonly<Record<string, string>> = {},
) {
  const params = new URLSearchParams(window.location.search);
  const value =
    params.get(queryKey) ??
    (legacyQueryKey ? params.get(legacyQueryKey) : null);
  const section = value ? (aliases[value] ?? value) : null;
  return section && allowed.includes(section) ? section : fallback;
}

function defaultFocusId(section: string) {
  return `section-${section}`;
}

/** Its heading already stands where the person looks: nothing to scroll. */
function startsInView(target: HTMLElement) {
  const { top, height } = target.getBoundingClientRect();
  const margin =
    Number.parseFloat(getComputedStyle(target).scrollMarginTop) || 0;
  // Two thirds: on a small phone a section starts just below the middle, under
  // the page's name, search and section picker, which have to stay in reach.
  return height > 0 && top >= margin && top <= (window.innerHeight * 2) / 3;
}

function focusSection(targetId: string, scroll: boolean) {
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
    if (
      scroll &&
      !startsInView(target) &&
      typeof target.scrollIntoView === 'function'
    ) {
      target.scrollIntoView({ block: 'start' });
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
  const focusIdForSection = options.focusIdForSection ?? defaultFocusId;
  const scrollOnNavigate = options.scrollOnNavigate ?? true;
  const allowedKey = allowedSections.join('\u0000');
  const allowed = useMemo(
    () => allowedKey.split('\u0000').filter(Boolean),
    [allowedKey],
  );
  const [activeSection, setActiveSection] = useState(() =>
    currentSection(allowed, fallbackSection, queryKey, legacyQueryKey, aliases),
  );
  const [hasSection, setHasSection] = useState(() =>
    new URLSearchParams(window.location.search).has(queryKey),
  );
  const cancelFocusRef = useRef<(() => void) | undefined>(undefined);

  // The section this page last moved focus to. A history event that lands on
  // the same section (a dialog's own entry closing) changes nothing the reader
  // is looking at, so it must not pull focus off the control they just used.
  const focusedSectionRef = useRef<string | null>(null);

  const syncFromLocation = useCallback(
    (event?: Event) => {
      // Back or Forward to anywhere but the announced return ends its intent.
      if (event?.type === 'popstate') dropReturnIntentUnlessAt(window.location);
      // Navigation dispatches popstate before the outgoing page unmounts.
      // Only the destination can validate its own section names.
      if (window.location.pathname !== pathname) {
        cancelFocusRef.current?.();
        return;
      }
      const params = new URLSearchParams(window.location.search);
      const requested =
        params.get(queryKey) ??
        (legacyQueryKey ? params.get(legacyQueryKey) : null);
      const next = currentSection(
        allowed,
        fallbackSection,
        queryKey,
        legacyQueryKey,
        aliases,
      );

      const hasHighlight = params.has('highlight');
      if (requested && !allowed.includes(aliases[requested] ?? requested)) {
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

      setActiveSection(next);
      setHasSection(
        Boolean(requested && allowed.includes(aliases[requested] ?? requested)),
      );
      const sameDestination =
        event?.type === 'popstate' && focusedSectionRef.current === next;
      if (sameDestination) return;
      cancelFocusRef.current?.();
      // A catalog leaf owns focus for `highlight`; section focus must never
      // race it and steal the final destination.
      const moveFocus =
        requested &&
        allowed.includes(aliases[requested] ?? requested) &&
        !hasHighlight;
      cancelFocusRef.current = moveFocus
        ? focusSection(focusIdForSection(next), scrollOnNavigate)
        : undefined;
      if (moveFocus) focusedSectionRef.current = next;
    },
    [
      aliases,
      allowed,
      fallbackSection,
      legacyQueryKey,
      pathname,
      queryKey,
      scrollOnNavigate,
      focusIdForSection,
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
        setActiveSection(section || fallbackSection);
        setHasSection(Boolean(section));
        cancelFocusRef.current?.();
        cancelFocusRef.current = section
          ? focusSection(focusIdForSection(section), scrollOnNavigate)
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
      scrollOnNavigate,
      focusIdForSection,
    ],
  );

  return { activeSection, hasSection, hrefForSection, navigateToSection };
}
