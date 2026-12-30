import { useFileSystemBrowseQuery } from '@kontourai/station-sdk';
import type { ApiRequestScope } from '@kontourai/station-sdk/client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { isComposingKeyEvent } from '../lib/isComposingKeyEvent';
import { DocumentGlyph, FolderGlyph } from './icons/Glyph';
import { FolderBrowserModal } from './modals/FolderBrowserModal';
import './PathAutocomplete.css';

/**
 * The rectangle an element is actually visible within: the nearest ancestor
 * that scrolls and therefore clips, or the viewport when nothing does.
 *
 * Exported so its own answer is provable without a browser fixture. `overflow`
 * is read from the computed style rather than inferred from a class name,
 * because a modal body only clips when the cascade says it does — and only the
 * FIRST such ancestor matters: anything above it clips this element only
 * through that one.
 */
export function scrollClipRect(element: Element): {
  top: number;
  bottom: number;
  left: number;
  right: number;
} {
  for (
    let parent = element.parentElement;
    parent;
    parent = parent.parentElement
  ) {
    const style = getComputedStyle(parent);
    const clips = [style.overflowY, style.overflowX].some(
      (overflow) => overflow === 'auto' || overflow === 'scroll',
    );
    if (!clips) continue;
    const rect = parent.getBoundingClientRect();
    return {
      top: rect.top,
      bottom: rect.bottom,
      left: rect.left,
      right: rect.right,
    };
  }
  return {
    top: 0,
    bottom: window.innerHeight,
    left: 0,
    right: window.innerWidth,
  };
}

/**
 * Is the anchor inside the rectangle that clips it?
 *
 * A zero-sized anchor answers YES. An element that has not been laid out —
 * jsdom measures nothing, and a field can render a frame before layout —
 * produces an all-zero rect, and hiding the list because a measurement is
 * unavailable would be a guess dressed as an observation. The rule this
 * function exists for is the OTHER direction: hide only when the anchor was
 * measured and is demonstrably outside.
 */
export function anchorIsWithinClip(
  anchor: { top: number; bottom: number; left: number; right: number },
  clip: { top: number; bottom: number; left: number; right: number },
): boolean {
  if (anchor.bottom === anchor.top && anchor.right === anchor.left) return true;
  return (
    anchor.bottom > clip.top &&
    anchor.top < clip.bottom &&
    anchor.right > clip.left &&
    anchor.left < clip.right
  );
}

const MAX_SUGGESTIONS = 8;

/** Windows drive-rooted values (`D:\…`, `D:/…`) browse like `~` and `/` do;
 * a bare `D:` is drive-RELATIVE and never gets suggestions. `\\` is the
 * server's Windows drive-listing level. */
const WINDOWS_DRIVE_PATH = /^[A-Za-z]:[\\/]/;

function isBrowsablePathValue(value: string, includeFiles = false): boolean {
  return (
    value.startsWith('/') ||
    value.startsWith('~') ||
    value === '\\' ||
    WINDOWS_DRIVE_PATH.test(value) ||
    (includeFiles && value.startsWith('\\\\'))
  );
}

/** A browse candidate that parsed down to a bare drive letter is
 * drive-RELATIVE (the process cwd on that drive) — promote it to the drive
 * root before it becomes a request. */
function normalizeBrowseCandidate(candidate: string): string {
  if (candidate === '') return '/';
  if (candidate === '~') return '~';
  if (/^[A-Za-z]:$/.test(candidate)) return `${candidate}\\`;
  return candidate;
}

function resolveBrowsePath(
  value: string,
  includeFiles = false,
): string | undefined {
  if (!isBrowsablePathValue(value, includeFiles)) return undefined;

  if (value === '~' || value === '/' || value === '\\') return value;

  if (/[\\/]$/.test(value)) {
    return normalizeBrowseCandidate(value.replace(/[\\/]+$/, ''));
  }

  const lastSeparator = Math.max(
    value.lastIndexOf('/'),
    value.lastIndexOf('\\'),
  );
  if (value.startsWith('~/') && lastSeparator === 1) {
    return '~';
  }
  if (lastSeparator <= 0) {
    return value.startsWith('~') ? '~' : '/';
  }
  return normalizeBrowseCandidate(value.substring(0, lastSeparator));
}

function buildSuggestionPath(basePath: string, entryName: string): string {
  if (basePath === '/' || basePath === '') {
    return `/${entryName}`;
  }
  if (basePath === '~') {
    return `~/${entryName}`;
  }
  return `${basePath.replace(/[\\/]$/, '')}/${entryName}`;
}

function normalizePathValue(value: string): string {
  if (value === '/' || value === '~' || value === '\\') return value;
  // A drive root with its separator (`D:\`, `D:/`) is already a root;
  // stripping the separator would corrupt it into drive-relative `D:`.
  if (/^[A-Za-z]:[\\/]+$/.test(value)) return value;
  return value.replace(/[\\/]+$/, '');
}

function getPathLabel(path: string): string {
  if (path === '/' || path === '~' || path === '\\') return path;
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

/** Picked suggestions keep a trailing separator so typing continues inside
 * them — the separator the picked path itself uses, so a Windows path stays
 * backslash-canonical and a drive root (`C:\`) does not double up. */
function withTrailingSeparator(path: string): string {
  if (/[\\/]$/.test(path)) return path;
  return `${path}${path.includes('\\') ? '\\' : '/'}`;
}

export function PathAutocomplete({
  value,
  onChange,
  onSubmit,
  onBlur,
  onFileSelect,
  placeholder,
  disabled,
  className,
  id,
  autoFocus = true,
  suggestionsInitiallyOpen = true,
  browsable = false,
  browseLabel,
  requestScope,
  gitTags = false,
  includeFiles = false,
  'aria-invalid': ariaInvalid,
  'aria-describedby': ariaDescribedBy,
}: {
  value: string;
  onChange: (v: string) => void;
  onSubmit?: () => void;
  onBlur?: () => void;
  onFileSelect?: (path: string) => void;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  id?: string;
  autoFocus?: boolean;
  suggestionsInitiallyOpen?: boolean;
  /**
   * Opt-in Browse affordance (#1014): renders a button beside the input that
   * opens the shared `FolderBrowserModal`. Off by default so existing
   * callers are unaffected until they adopt it.
   */
  browsable?: boolean;
  /** Words on the Browse button instead of its folder icon (still opens the browser). */
  browseLabel?: string;
  requestScope?: ApiRequestScope;
  /**
   * Tag a suggestion "Git" when the server marked it a Git repository, and
   * leave every other suggestion untagged, instead of the generic
   * "match" and "folder" tags that say nothing about the folder.
   */
  gitTags?: boolean;
  includeFiles?: boolean;
  /** Set when the host has a field-level error to bind to this input. */
  'aria-invalid'?: boolean | undefined;
  'aria-describedby'?: string | undefined;
}) {
  const [selectedIdx, setSelectedIdx] = useState(-1);
  const [userDismissed, setUserDismissed] = useState(false);
  const [active, setActive] = useState(suggestionsInitiallyOpen);
  const [showBrowser, setShowBrowser] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const pickingRef = useRef(false);
  const outsidePointerRef = useRef(false);
  const pickingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const blurTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Guards the input's own 200ms blur-dismiss timer while the folder browser
  // is open. Without this, a blur timer scheduled the instant Browse steals
  // focus can fire well after the dialog closes and the input regains focus
  // — dismissing suggestions the user just reopened by refocusing/typing.
  // That race is exactly the #998 class this component's mount identity is
  // designed to avoid (the modal renders as a sibling here; the input never
  // unmounts), so this guard is belt-and-braces against the same failure
  // mode reappearing through a different trigger.
  const browsingRef = useRef(false);

  useEffect(() => {
    if (autoFocus) inputRef.current?.focus();
  }, [autoFocus]);

  // A path set from outside the field (a link that names a folder, a picked
  // suggestion) is identified by its end, so show that end; a path being
  // typed keeps the caret where the person put it.
  const typedValueRef = useRef(value);
  useEffect(() => {
    const input = inputRef.current;
    if (!input || value === typedValueRef.current) return;
    typedValueRef.current = value;
    // Moving the caret of an unfocused field can focus it in WebKit, raising
    // the phone keyboard; only the scroll position is needed then.
    if (document.activeElement === input)
      input.setSelectionRange(value.length, value.length);
    input.scrollLeft = input.scrollWidth;
  }, [value]);

  const shouldSuggest = isBrowsablePathValue(value, includeFiles);
  const endsWithSlash = /[\\/]$/.test(value);
  const browsePath = resolveBrowsePath(value, includeFiles);
  const normalizedValue = normalizePathValue(value);
  const prefix = !shouldSuggest
    ? ''
    : endsWithSlash
      ? ''
      : value
          .substring(
            Math.max(value.lastIndexOf('/'), value.lastIndexOf('\\')) + 1,
          )
          .toLowerCase();

  const { data } = useFileSystemBrowseQuery(browsePath, {
    enabled: shouldSuggest,
    ...(requestScope ? { requestScope } : {}),
  });

  const suggestions = useMemo(() => {
    if (!shouldSuggest || !browsePath) {
      return [];
    }
    const items: Array<{
      badge: string;
      label: string;
      path: string;
      variant: 'exact' | 'directory';
      isDirectory: boolean;
    }> = [];
    const seen = new Set<string>();
    const entries = data?.entries ?? [];
    const named = getPathLabel(normalizedValue);
    const exactEntry =
      endsWithSlash || !prefix
        ? undefined
        : (entries.find((entry) => entry.isDirectory && entry.name === named) ??
          entries.find(
            (entry) => entry.isDirectory && entry.name.toLowerCase() === prefix,
          ));

    if (exactEntry) {
      const exactPath = normalizedValue;
      if (exactPath && !seen.has(exactPath)) {
        seen.add(exactPath);
        items.push({
          path: exactPath,
          label: getPathLabel(exactPath),
          badge: gitTags ? (exactEntry.isGitRepository ? 'Git' : '') : 'folder',
          variant: 'exact',
          isDirectory: true,
        });
      }
    }

    for (const entry of entries) {
      if (!includeFiles && !entry.isDirectory) continue;
      // Listed above as it was typed; `~/work` and its full path are one folder.
      if (entry === exactEntry) continue;
      // Prefix match (not substring): typing "de" must surface `dev`/`Desktop`
      // but never `.codex`/`.claude`, which only *contain* "de".
      if (prefix && !entry.name.toLowerCase().startsWith(prefix)) continue;

      // Prefer the server's own canonical path for the entry (Windows
      // listings are backslash-canonical; drive entries carry their root);
      // the local join is the older-server fallback.
      const path = entry.path ?? buildSuggestionPath(browsePath, entry.name);
      if (seen.has(path)) continue;
      seen.add(path);
      items.push({
        path,
        label: entry.name,
        badge: !entry.isDirectory
          ? 'file'
          : gitTags
            ? entry.isGitRepository
              ? 'Git'
              : ''
            : entry.name.toLowerCase() === prefix
              ? 'folder'
              : 'match',
        variant: 'directory',
        isDirectory: entry.isDirectory,
      });
    }

    // Exact match first, then prefix matches alphabetically; cap the list so
    // a wide directory does not flood the dropdown.
    items.sort((a, b) => {
      if (a.variant === 'exact' && b.variant !== 'exact') return -1;
      if (b.variant === 'exact' && a.variant !== 'exact') return 1;
      const aExact = a.label.toLowerCase() === prefix;
      const bExact = b.label.toLowerCase() === prefix;
      if (aExact !== bExact) return aExact ? -1 : 1;
      return a.label.localeCompare(b.label);
    });

    return items.slice(0, MAX_SUGGESTIONS);
  }, [
    browsePath,
    data?.entries,
    endsWithSlash,
    gitTags,
    includeFiles,
    normalizedValue,
    prefix,
    shouldSuggest,
  ]);

  const wouldShow = active && !userDismissed && suggestions.length > 0;
  /*
   * #1582 E6. The list is `position: absolute` inside the field, so it moves
   * with its input already — what it did NOT do is stop rendering when the
   * input left the scrollport it lives in. Scrolling the New Project modal's
   * body by 220px put the input 177px above the visible area while the list,
   * which hangs below the input and is taller than the gap, still painted 138px
   * of itself over the Description field: a suggestion list with no field,
   * anchored to something the reader cannot see.
   *
   * Measured rather than assumed: the input's rect against the rect of the
   * nearest scrollable ancestor. It re-evaluates on any scroll (capture, so
   * scrolls inside the modal body are seen) and on resize, and it is only ever
   * a display decision — nothing is dismissed, so scrolling back reveals the
   * same list with the same selection.
   */
  const [anchorVisible, setAnchorVisible] = useState(true);
  useEffect(() => {
    if (!wouldShow) return;
    const measure = () => {
      const input = inputRef.current;
      if (!input) return;
      setAnchorVisible(
        anchorIsWithinClip(
          input.getBoundingClientRect(),
          scrollClipRect(input),
        ),
      );
    };
    measure();
    window.addEventListener('scroll', measure, true);
    window.addEventListener('resize', measure);
    return () => {
      window.removeEventListener('scroll', measure, true);
      window.removeEventListener('resize', measure);
    };
  }, [wouldShow]);
  const show = wouldShow && anchorVisible;

  const dismiss = useCallback(() => {
    setSelectedIdx(-1);
    setUserDismissed(true);
    setActive(false);
  }, []);

  // A blur can be armed for reasons that have nothing to do with the user
  // choosing to leave the field (e.g. a remount elsewhere in the tree
  // stealing then returning focus). If the input is re-engaged before the
  // 200ms blur timer fires, that timer is stale and must not dismiss a
  // dropdown the user never asked to close.
  const cancelBlurTimer = useCallback(() => {
    if (blurTimerRef.current) {
      clearTimeout(blurTimerRef.current);
      blurTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    if (!show) return;
    const isInside = (target: EventTarget | null) =>
      target instanceof Node && !!rootRef.current?.contains(target);
    const onPointerDown = (event: PointerEvent) => {
      outsidePointerRef.current = !isInside(event.target);
    };
    const onFocusIn = (event: FocusEvent) => {
      // A pointer press moves focus before the ensuing click. On mobile the
      // suggestion list participates in layout, so removing it here would
      // move the intended target out from under the pointer. Let the click
      // complete, then dismiss the list.
      if (!outsidePointerRef.current && !isInside(event.target)) dismiss();
    };
    const onClick = (event: MouseEvent) => {
      if (outsidePointerRef.current && !isInside(event.target)) dismiss();
      outsidePointerRef.current = false;
    };
    const onPointerCancel = () => {
      if (outsidePointerRef.current) dismiss();
      outsidePointerRef.current = false;
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('focusin', onFocusIn, true);
    document.addEventListener('click', onClick);
    document.addEventListener('pointercancel', onPointerCancel, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('focusin', onFocusIn, true);
      document.removeEventListener('click', onClick);
      document.removeEventListener('pointercancel', onPointerCancel, true);
    };
  }, [dismiss, show]);

  useEffect(
    () => () => {
      if (pickingTimerRef.current) clearTimeout(pickingTimerRef.current);
      if (blurTimerRef.current) clearTimeout(blurTimerRef.current);
    },
    [],
  );

  // Keyed on `value` (what the user actually typed), not `suggestions` (the
  // async-arriving browse-query data derived from it) — an explicit Escape
  // dismissal (`setUserDismissed(true)`) must stay dismissed for that same
  // value even if the in-flight filesystem browse query for it resolves
  // afterwards; only the user typing something new should re-open the
  // dropdown. Found by a full Playwright run: a delayed
  // `useFileSystemBrowseQuery` resolution after Escape was silently
  // re-opening the dropdown over whatever button sat below it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: value is an intentional trigger, not read in the body.
  useEffect(() => {
    setSelectedIdx(-1);
    setUserDismissed(false);
  }, [value]);

  const pick = ({ path, isDirectory }: (typeof suggestions)[number]) => {
    pickingRef.current = true;
    onChange(isDirectory ? withTrailingSeparator(path) : path);
    setUserDismissed(false);
    setActive(true);
    inputRef.current?.focus();
    if (!isDirectory) {
      dismiss();
      onFileSelect?.(path);
    }
    if (pickingTimerRef.current) clearTimeout(pickingTimerRef.current);
    pickingTimerRef.current = setTimeout(() => {
      pickingRef.current = false;
    }, 300);
  };

  const openBrowser = () => {
    // Cancel any dismiss timer the ensuing blur (Browse stealing focus) is
    // about to schedule or has already scheduled — mousedown moves focus,
    // and therefore fires the input's blur handler, before this click
    // handler runs.
    cancelBlurTimer();
    browsingRef.current = true;
    // Hide the suggestion dropdown while the folder browser dialog is open
    // — the two would otherwise render on top of each other.
    dismiss();
    setShowBrowser(true);
  };

  const handleBrowserSelect = (path: string) => {
    onChange(withTrailingSeparator(path));
    setUserDismissed(false);
    setActive(true);
  };

  const handleBrowserClose = () => {
    browsingRef.current = false;
    setShowBrowser(false);
    // Return focus to the input synchronously, ahead of the dialog's own
    // unmount and return-focus restore, so a later stale timer or a
    // trigger-button restore cannot leave the suggestion dropdown out of
    // sync with what is actually focused (the #998 class).
    inputRef.current?.focus();
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    // Escape is also meaningful while the browse request is still in flight.
    // Mark the current value dismissed before suggestions exist so a late
    // response cannot open the dropdown over the next control.
    if (e.key === 'Escape') {
      // Blurring inside a dialog strands focus on body. Leave the next
      // Escape to the dialog once this value's suggestions are dismissed.
      const dialog = e.currentTarget.closest('[role="dialog"]');
      if (dialog && (!shouldSuggest || userDismissed)) return;
      e.preventDefault();
      dismiss();
      if (!dialog) inputRef.current?.blur();
      return;
    }
    if (!show || suggestions.length === 0) {
      if (e.key === 'Enter' && !isComposingKeyEvent(e)) {
        onSubmit?.();
      }
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSelectedIdx((i) => Math.min(i + 1, suggestions.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSelectedIdx((i) => Math.max(i - 1, 0));
    } else if (e.key === 'Tab' && !includeFiles) {
      e.preventDefault();
      const exactSuggestion = suggestions.find(
        (suggestion) => suggestion.variant === 'exact',
      );
      if (exactSuggestion) {
        pick(exactSuggestion);
      } else if (suggestions.length === 1) {
        pick(suggestions[0]);
      } else if (suggestions.length > 1) {
        setSelectedIdx((i) => (i + 1) % suggestions.length);
      }
    } else if (e.key === 'Enter' && !isComposingKeyEvent(e)) {
      if (selectedIdx >= 0) {
        e.preventDefault();
        pick(suggestions[selectedIdx]);
      } else {
        const exactSuggestion = suggestions.find(
          (suggestion) =>
            suggestion.variant === 'exact' ||
            (includeFiles &&
              !suggestion.isDirectory &&
              suggestion.path === normalizedValue),
        );
        if (exactSuggestion) {
          e.preventDefault();
          pick(exactSuggestion);
        } else if (suggestions.length === 1 && !includeFiles) {
          e.preventDefault();
          pick(suggestions[0]);
        } else {
          dismiss();
          onSubmit?.();
        }
      }
    }
  };

  return (
    <div className="path-autocomplete" ref={rootRef}>
      <div className="path-autocomplete__row">
        <input
          id={id}
          ref={inputRef}
          className={className ?? 'editor-input path-autocomplete__input'}
          type="text"
          value={value}
          onChange={(e) => {
            cancelBlurTimer();
            typedValueRef.current = e.target.value;
            onChange(e.target.value);
            setUserDismissed(false);
            setActive(true);
          }}
          onKeyDown={onKeyDown}
          onBlur={() => {
            if (browsingRef.current) return;
            if (blurTimerRef.current) clearTimeout(blurTimerRef.current);
            blurTimerRef.current = setTimeout(() => {
              if (!pickingRef.current) {
                dismiss();
                onBlur?.();
              }
            }, 200);
          }}
          onFocus={() => {
            cancelBlurTimer();
            setUserDismissed(false);
            setActive(true);
          }}
          placeholder={placeholder}
          disabled={disabled}
          aria-invalid={ariaInvalid}
          aria-describedby={ariaDescribedBy}
        />
        {browsable && (
          <button
            type="button"
            className={`path-autocomplete__browse-btn${
              browseLabel ? ' path-autocomplete__browse-btn--labelled' : ''
            }`}
            onClick={openBrowser}
            disabled={disabled}
            title={browseLabel ? undefined : 'Browse for a folder'}
            aria-label={browseLabel ? undefined : 'Browse for a folder'}
          >
            {browseLabel ?? <FolderGlyph />}
          </button>
        )}
      </div>
      {browsable && showBrowser && (
        <FolderBrowserModal
          requestScope={requestScope}
          initialPath={resolveBrowsePath(value) ?? ''}
          onSelect={handleBrowserSelect}
          onClose={handleBrowserClose}
        />
      )}
      {show && (
        <div className="path-autocomplete__dropdown">
          {suggestions.map((suggestion, i) => (
            <button
              key={suggestion.path}
              className={`path-autocomplete__option${
                i === selectedIdx ? ' path-autocomplete__option--selected' : ''
              }`}
              onPointerDown={() => pick(suggestion)}
              onClick={(event) => {
                if (includeFiles && event.detail === 0) pick(suggestion);
              }}
              type="button"
            >
              <span className="path-autocomplete__icon">
                {suggestion.isDirectory ? <FolderGlyph /> : <DocumentGlyph />}
              </span>
              <span className="path-autocomplete__content">
                <span className="path-autocomplete__label-row">
                  <span className="path-autocomplete__label">
                    {suggestion.label}
                  </span>
                  {suggestion.badge && (
                    <span
                      className={`path-autocomplete__badge${
                        gitTags ? ' path-autocomplete__badge--git' : ''
                      }`}
                    >
                      {suggestion.badge}
                    </span>
                  )}
                </span>
                <span className="path-autocomplete__path">
                  <bdi>{suggestion.path}</bdi>
                </span>
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
