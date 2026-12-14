import {
  UNIFIED_SEARCH_V1,
  type UnifiedSearchOpenLocator,
  type UnifiedSearchResult,
} from '@kontourai/station-contracts/unified-search';
import { useUnifiedSearchQuery } from '@kontourai/station-sdk';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { navigationStore } from '../../contexts/navigation-store';
import { openChatsStore } from '../../contexts/open-chats-store';
import { isComposingKeyEvent } from '../../lib/isComposingKeyEvent';
import { Button } from '../Button';
import { Dialog } from '../Dialog';
import { Empty, ErrorState, SkeletonBlock } from '../state';
import { ExactMessageInspector } from './ExactMessageInspector';

import {
  type FindFilter,
  GlobalFind,
  type GlobalFindShell,
} from './GlobalFind';

export type { GlobalFindShell } from './GlobalFind';

const sourceLabel = (id: string) =>
  id === 'station.tasks'
    ? 'Tasks'
    : id === 'station.messages'
      ? 'Messages'
      : 'Unsupported source';
export default function WorkspaceSearchPalette({
  query,
  onQueryChange,
  onClose,
  onCommands,
  projectId: initialProject,
  initialFilter = 'All',
  returnFocusTarget,
  find,
}: {
  query: string;
  onQueryChange: (query: string) => void;
  onClose: () => void;
  /** Return to the command palette; omitted where search was not opened from it. */
  onCommands?: () => void;
  /** The Project slug to scope Tasks and messages to. */
  projectId?: string;
  initialFilter?: FindFilter;
  returnFocusTarget?: HTMLElement;
  find?: GlobalFindShell;
}) {
  const [projectId, setProjectId] = useState(initialProject);
  const [filter, setFilter] = useState<FindFilter>(initialFilter);
  const shellOnly =
    !!find &&
    (filter === 'Chats' ||
      filter === 'Commands' ||
      query.trimStart().startsWith('>'));
  const scope = useHostRequestAuthorityScope();
  const [debounced, setDebounced] = useState('');
  const [active, setActive] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const [selected, setSelected] = useState<{
    locator: Extract<UnifiedSearchOpenLocator, { kind: 'session-message' }>;
    scope: NonNullable<typeof scope>;
  } | null>(null);
  const flight = useRef<AbortController | null>(null);
  const invalidate = () => {
    flight.current?.abort();
    flight.current = null;
    setOpening(false);
  };
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(query.trim()), 200);
    return () => window.clearTimeout(timer);
  }, [query]);
  useEffect(() => {
    if (!scope?.isCurrent()) flight.current?.abort();
    return () => {
      flight.current?.abort();
    };
  }, [scope]);
  useEffect(() => {
    if (selected && (selected.scope !== scope || !selected.scope.isCurrent()))
      setSelected(null);
  }, [scope, selected]);
  const request = useMemo(
    () => ({
      version: UNIFIED_SEARCH_V1,
      query: debounced,
      filters: {
        kinds: (filter === 'Tasks'
          ? ['task']
          : filter === 'Messages'
            ? ['message']
            : ['task', 'message']) as ('task' | 'message')[],
        ...(projectId ? { projectId } : {}),
      },
    }),
    [debounced, projectId, filter],
  );
  const search = useUnifiedSearchQuery(request, {
    requestScope: scope,
    enabled:
      !shellOnly &&
      (!selected || !!find) &&
      query.trim() === debounced &&
      debounced.length >= 2,
  });
  const ready =
    !shellOnly &&
    scope?.isCurrent() &&
    query.trim() === debounced &&
    debounced.length >= 2;
  const rows = ready ? (search.data?.results ?? []) : [];
  const current = (
    captured: NonNullable<typeof scope>,
    controller: AbortController,
  ) =>
    !controller.signal.aborted &&
    flight.current === controller &&
    captured.isCurrent();
  async function activate(intent: UnifiedSearchResult['openIntent']) {
    if (!scope?.isCurrent() || flight.current) return;
    const locator: UnifiedSearchOpenLocator | undefined =
      intent.kind === 'task'
        ? intent
        : intent.kind === 'session-message' && intent.matchedEventId
          ? {
              kind: 'session-message',
              sessionId: intent.sessionId,
              matchedEventId: intent.matchedEventId,
            }
          : undefined;
    if (!locator) {
      setNotice('This result can’t be opened.');
      return;
    }
    const captured = scope;
    const controller = new AbortController();
    flight.current = controller;
    setOpening(true);
    setNotice(null);
    const resolve = async () => {
      if (!current(captured, controller)) return false;
      const { resolveSearchOpen } = await import(
        '@kontourai/station-sdk/client'
      );
      if (!current(captured, controller)) return false;
      const result = await resolveSearchOpen(captured.apiBase, locator, {
        requestScope: captured,
        signal: controller.signal,
      });
      if (!current(captured, controller) || result.state !== 'resolved')
        return false;
      const target = result.target;
      return locator.kind === 'task'
        ? target.kind === 'task' &&
            target.taskId === locator.taskId &&
            target.projectId === locator.projectId
        : target.kind === 'session-message' &&
            target.sessionId === locator.sessionId &&
            target.matchedEventId === locator.matchedEventId;
    };
    try {
      if (locator.kind === 'task') {
        const committed = await navigationStore.navigateWithPrecommit(
          `/tasks/${encodeURIComponent(locator.taskId)}`,
          {
            current: () => current(captured, controller),
            prepare: resolve,
            signal: controller.signal,
          },
        );
        if (committed) onClose();
        else if (current(captured, controller))
          setNotice('This Task didn’t open. It may no longer be available.');
      } else if (await resolve()) {
        setSelected({ locator, scope: captured });
      } else if (current(captured, controller))
        setNotice(
          'Couldn’t open this message. You may no longer have access to it.',
        );
    } catch {
      if (current(captured, controller))
        setNotice('Couldn’t open this result.');
    } finally {
      if (flight.current === controller) {
        flight.current = null;
        setOpening(false);
      }
    }
  }
  async function openChat(id: string, attached: boolean) {
    if (!scope?.isCurrent() || flight.current) return;
    const captured = scope;
    const controller = new AbortController();
    flight.current = controller;
    setOpening(true);
    setNotice(null);
    try {
      if (attached && find) {
        const { resolveConversationOpen } = await import(
          '@kontourai/station-sdk/conversation-open'
        );
        if (!current(captured, controller)) return;
        const result = await resolveConversationOpen(id, captured.apiBase, {
          requestScope: captured,
          signal: controller.signal,
        });
        if (!current(captured, controller)) return;
        if (
          result.status === 'resolved' &&
          result.conversation.id === id &&
          result.conversation.controlMode === 'read-only-attached'
        ) {
          find.showSession(result.currentSessionId);
          onClose();
        } else {
          setNotice('This session is no longer available to read.');
        }
        return;
      }
      const opened = await openChatsStore.openConversation(
        id,
        () => current(captured, controller),
        { signal: controller.signal, revealDock: true },
      );
      if (current(captured, controller)) {
        if (opened) onClose();
        else setNotice('Couldn’t open this chat.');
      }
    } catch {
      if (current(captured, controller)) setNotice('Couldn’t open this chat.');
    } finally {
      if (flight.current === controller) {
        flight.current = null;
        setOpening(false);
      }
    }
  }
  const changeQuery = (value: string) => {
    invalidate();
    setNotice(null);
    setActive(0);
    onQueryChange(value);
  };
  const inspector = selected?.scope.isCurrent() ? (
    <ExactMessageInspector
      locator={selected.locator}
      scope={selected.scope}
      onClose={onClose}
      onBack={() => setSelected(null)}
    />
  ) : null;
  if (find)
    return (
      <GlobalFind
        shell={find}
        query={query}
        onQuery={changeQuery}
        onClose={onClose}
        projectId={projectId}
        onProject={(id) => {
          invalidate();
          setNotice(null);
          setProjectId(id);
        }}
        filter={filter}
        onFilter={(next) => {
          invalidate();
          setNotice(null);
          setFilter(next);
        }}
        ready={!!ready}
        search={search}
        rows={rows}
        scope={scope}
        opening={opening}
        notice={notice}
        openChat={openChat}
        activate={activate}
        inspector={inspector}
      />
    );
  if (inspector) return inspector;
  const scopeLabel =
    initialFilter === 'Tasks'
      ? 'Search Tasks'
      : initialFilter === 'Messages'
        ? 'Search chat messages'
        : undefined;
  return (
    <Dialog
      title={
        projectId ? 'Search Project' : (scopeLabel ?? 'Search this Station')
      }
      returnFocusTarget={returnFocusTarget}
      panelClassName="workspace-search"
      initialFocusRef={inputRef}
      initialFocusPolicy="always"
      closeLabel="Close search"
      onClose={onClose}
      size="lg"
      subtitle={initialFilter === 'All' ? 'Tasks and messages' : undefined}
      footer={
        onCommands && (
          <Button
            variant="secondary"
            onClick={() => {
              invalidate();
              onCommands();
            }}
          >
            Back to commands
          </Button>
        )
      }
    >
      <input
        ref={inputRef}
        className="global-find__field"
        type="text"
        aria-label={
          projectId
            ? "Search this Project's work"
            : (scopeLabel ?? "Search this Station's work")
        }
        placeholder={
          scopeLabel ? `${scopeLabel}…` : 'Search tasks and messages…'
        }
        value={query}
        role="combobox"
        aria-expanded="true"
        aria-controls="workspace-search-results"
        aria-activedescendant={
          rows.length
            ? `workspace-result-${Math.min(active, rows.length - 1)}`
            : undefined
        }
        onChange={(event) => changeQuery(event.target.value)}
        onKeyDown={(event) => {
          if (isComposingKeyEvent(event)) return;
          if (
            rows.length &&
            (event.key === 'ArrowDown' || event.key === 'ArrowUp')
          ) {
            event.preventDefault();
            const next =
              (active + (event.key === 'ArrowDown' ? 1 : rows.length - 1)) %
              rows.length;
            setActive(next);
            document
              .getElementById(`workspace-result-${next}`)
              ?.scrollIntoView?.({ block: 'nearest' });
          }
          if (event.key === 'Enter') {
            event.preventDefault();
            const row = rows[Math.min(active, rows.length - 1)];
            if (row) void activate(row.openIntent);
          }
        }}
      />
      {query.trim().length === 1 && (
        <p role="status">Enter at least 2 characters.</p>
      )}
      {notice && <p role="status">{notice}</p>}
      {!scope?.isCurrent() ? (
        <ErrorState
          title="Search unavailable"
          description="Sign in to this Station to search its work."
        />
      ) : ready && search.isError ? (
        <ErrorState
          title="Search unavailable"
          action={<Button onClick={() => void search.refetch()}>Retry</Button>}
        />
      ) : search.isFetching || opening ? (
        <SkeletonBlock
          count={1}
          label={opening ? 'Opening result' : 'Searching this Station'}
        />
      ) : null}
      {ready &&
        search.data?.sources
          .filter((source) => !scopeLabel || source.state !== 'available')
          .map((source) => (
            <p role="status" key={source.providerId}>
              {sourceLabel(source.providerId)}: {source.state}
              {source.state === 'partial' ? ' (first results only)' : ''}
            </p>
          ))}
      {ready &&
        !search.isFetching &&
        rows.length === 0 &&
        query.trim().length >= 2 &&
        !search.isError &&
        search.data?.state === 'complete' && (
          <Empty
            variant="compact"
            label={
              projectId
                ? 'No matching work in this Project'
                : 'No matching work on this Station'
            }
          />
        )}
      <div
        id="workspace-search-results"
        className="command-palette__results global-find__results"
        role="listbox"
        aria-label="Workspace search results"
      >
        {rows.map((row, index) => (
          <Button
            variant="ghost"
            className="command-palette__option"
            tabIndex={-1}
            role="option"
            aria-selected={index === Math.min(active, rows.length - 1)}
            id={`workspace-result-${index}`}
            key={row.key}
            disabled={opening}
            onClick={() => void activate(row.openIntent)}
          >
            <span className="command-palette__option-label">
              <strong>{row.title}</strong>
              {!scopeLabel && (
                <small className="global-find__context">
                  {sourceLabel(row.providerId)}
                </small>
              )}
              {row.scope?.projectId && (
                <small className="global-find__context">
                  Project {row.scope.projectId}
                </small>
              )}
              {row.currentness.state !== 'current' && (
                <small className="global-find__context">
                  {row.currentness.state}
                </small>
              )}
              {row.snippet && (
                <span className="command-palette__option-detail">
                  {row.snippet}
                </span>
              )}
            </span>
          </Button>
        ))}
      </div>
    </Dialog>
  );
}
