import { BROWSER_PANE_TAB_LIMIT } from '@kontourai/station-contracts/workspace-browser-pane';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Button } from '../../components/Button';
import { IconButton } from '../../components/IconButton';
import { CloseGlyph, PlusGlyph } from '../../components/icons/Glyph';
import {
  type KeyboardShortcut,
  useOptionalKeyboardShortcuts,
} from '../../contexts/KeyboardShortcutsContext';
import { useSessionEnd } from '../../float-over-chat/EndSession';
import { nextTabIndex } from '../../utils/tab-navigation';
import {
  type BrowserPaneApi,
  browserPaneKeys,
  describeBrowserFailure,
} from './browserPaneApi';

export function BrowserTabs({
  apiBase,
  api,
  projectSlug,
  ids,
  selected,
  onSelect,
  onChange,
  readOnly = false,
  browserFocused,
  experienceEnabled,
}: {
  apiBase: string;
  api: BrowserPaneApi;
  projectSlug: string;
  ids: string[];
  selected: string;
  onSelect: (id: string) => void;
  onChange: (ids: string[], selected: string) => void;
  readOnly?: boolean;
  browserFocused: boolean;
  experienceEnabled: boolean;
}) {
  const shortcutStore = useOptionalKeyboardShortcuts();
  const queryClient = useQueryClient();
  const [notice, setNotice] = useState<string | null>(null);
  const [closedUrl, setClosedUrl] = useState<string | null>(null);
  const [closedSelectedId, setClosedSelectedId] = useState<string | null>(null);
  const closedIds = useRef(new Set<string>());
  const sessions = useQuery({
    queryKey: browserPaneKeys.sessions(apiBase, projectSlug),
    queryFn: ({ signal }) => api.sessions(projectSlug, signal),
    refetchInterval: 3_000,
    retry: false,
  });
  useEffect(() => {
    if (sessions.data) {
      const liveIds = new Set(
        sessions.data.map((entry) => entry.browserSessionId),
      );
      for (const id of closedIds.current)
        if (!liveIds.has(id)) closedIds.current.delete(id);
    }
    const popup = sessions.data?.find(
      (entry) =>
        entry.state === 'live' &&
        entry.openerBrowserSessionId &&
        ids.includes(entry.openerBrowserSessionId) &&
        !ids.includes(entry.browserSessionId) &&
        !closedIds.current.has(entry.browserSessionId),
    );
    if (popup && ids.length < BROWSER_PANE_TAB_LIMIT)
      onChange([...ids, popup.browserSessionId], popup.browserSessionId);
  }, [sessions.data, ids, onChange]);
  const create = useMutation({
    mutationFn: (url: string) => api.create({ projectSlug, url }),
    onSuccess: (next, url) => {
      setNotice(null);
      if (url === closedUrl) setClosedUrl(null);
      if (closedSelectedId === selected) {
        onChange(
          [
            ...ids.filter((id) => id !== closedSelectedId),
            next.browserSessionId,
          ],
          next.browserSessionId,
        );
        setClosedSelectedId(null);
      } else onSelect(next.browserSessionId);
    },
    onError: (error) => setNotice(describeBrowserFailure(error)),
  });
  const end = useSessionEnd();
  const close = useMutation({
    mutationFn: (id: string) => api.close(id),
    onSuccess: (result, id) => {
      closedIds.current.add(id);
      queryClient.setQueryData(browserPaneKeys.session(apiBase, id), result);
      setClosedUrl(
        sessions.data?.find((entry) => entry.browserSessionId === id)?.url ??
          null,
      );
      const remaining = ids.filter((candidate) => candidate !== id);
      if (remaining.length === 0) setClosedSelectedId(id);
      const next =
        id === selected
          ? remaining[Math.min(ids.indexOf(id), remaining.length - 1)]
          : selected;
      if (next) onChange(remaining, next);
      setNotice(null);
    },
    onError: (error) => setNotice(describeBrowserFailure(error)),
  });
  const actions = useRef<Record<string, KeyboardShortcut['handler']>>({});
  actions.current = {
    newTab: () => {
      if (!readOnly && ids.length < BROWSER_PANE_TAB_LIMIT && !create.isPending)
        create.mutate('about:blank');
    },
    closeTab: () => {
      if (readOnly || !experienceEnabled) return false;
      if (!close.isPending) end.ask('browser', () => close.mutate(selected));
    },
    reopenTab: () => {
      if (
        !readOnly &&
        closedUrl &&
        ids.length < BROWSER_PANE_TAB_LIMIT &&
        !create.isPending
      )
        create.mutate(closedUrl);
    },
  };
  useLayoutEffect(() => {
    if (!shortcutStore || !browserFocused) return;
    const entries = [
      {
        id: 'newTab',
        key: 't',
        modifiers: ['cmd'] as const,
        description: 'New Browser tab',
      },
      {
        id: 'closeTab',
        key: 'w',
        modifiers: ['cmd'] as const,
        description: 'Close Browser tab',
      },
      {
        id: 'reopenTab',
        key: 't',
        modifiers: ['cmd', 'shift'] as const,
        description: 'Reopen Browser tab',
      },
    ];
    const releases = entries.map((entry) =>
      shortcutStore.register({
        ...entry,
        id: `browser.${entry.id}`,
        modifiers: [...entry.modifiers],
        when: 'browserFocused',
        handler: () => {
          if (experienceEnabled || entry.id === 'closeTab')
            return actions.current[entry.id]?.();
        },
      }),
    );
    return () => {
      for (const release of releases) release();
    };
  }, [shortcutStore, browserFocused, experienceEnabled]);
  return (
    <>
      {end.dialog}
      <section className="browser-tabs" aria-label="Browser tabs">
        <div className="browser-tabs__list" role="tablist" aria-label="Pages">
          {ids.map((id, index) => {
            const session = sessions.data?.find(
              (entry) => entry.browserSessionId === id,
            );
            const url = session?.url;
            const favicon =
              experienceEnabled &&
              session?.favicon &&
              session.favicon.length <= 43764 &&
              /^data:image\/(?:png|jpeg|gif|webp|x-icon);base64,[A-Za-z0-9+/]+=*$/.test(
                session.favicon,
              )
                ? session.favicon
                : undefined;
            const label =
              url === 'about:blank'
                ? 'New tab'
                : session?.title || url || 'Browser page';
            return (
              <div
                className="browser-tabs__item"
                key={id}
                // A closed session's tab stays (it can be reopened) but no
                // longer looks like a live page.
                data-closed={session?.state === 'closed' || undefined}
              >
                <button
                  type="button"
                  className="browser-tabs__tab"
                  role="tab"
                  aria-selected={id === selected}
                  tabIndex={id === selected ? 0 : -1}
                  title={label}
                  onClick={() => onSelect(id)}
                  onKeyDown={(event) => {
                    const nextIndex = nextTabIndex(
                      index,
                      ids.length,
                      event.key,
                    );
                    if (nextIndex === null) return;
                    // Alt reorders, and only sideways: Alt+Home and the
                    // vertical arrows stay with the browser.
                    if (
                      event.altKey &&
                      event.key !== 'ArrowLeft' &&
                      event.key !== 'ArrowRight'
                    )
                      return;
                    event.preventDefault();
                    if (event.altKey) {
                      const reordered = [...ids];
                      [reordered[index], reordered[nextIndex]] = [
                        reordered[nextIndex],
                        reordered[index],
                      ];
                      onChange(reordered, selected);
                    } else {
                      onSelect(ids[nextIndex]);
                      const tablist =
                        event.currentTarget.closest('[role="tablist"]');
                      tablist
                        ?.querySelectorAll<HTMLButtonElement>('[role="tab"]')
                        [nextIndex]?.focus();
                    }
                  }}
                >
                  {favicon ? (
                    <img
                      className="browser-tabs__favicon"
                      src={favicon}
                      alt=""
                    />
                  ) : null}
                  {label}
                </button>
                <IconButton
                  className="browser-tabs__close"
                  aria-label={`Close ${label}`}
                  disabled={readOnly || close.isPending}
                  onClick={() => end.ask('browser', () => close.mutate(id))}
                >
                  <CloseGlyph />
                </IconButton>
              </div>
            );
          })}
        </div>
        <IconButton
          aria-label="New tab"
          disabled={
            readOnly || ids.length >= BROWSER_PANE_TAB_LIMIT || create.isPending
          }
          onClick={() => create.mutate('about:blank')}
          title={`New tab (up to ${BROWSER_PANE_TAB_LIMIT} per pane)`}
        >
          <PlusGlyph />
        </IconButton>
        {closedUrl ? (
          <Button
            disabled={
              readOnly ||
              ids.length >= BROWSER_PANE_TAB_LIMIT ||
              create.isPending
            }
            onClick={() => create.mutate(closedUrl)}
          >
            Reopen tab
          </Button>
        ) : null}
      </section>
      {notice ? <p role="status">{notice}</p> : null}
    </>
  );
}
