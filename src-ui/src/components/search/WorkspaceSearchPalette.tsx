import { surfaceDeepLink } from '@kontourai/station-contracts/surface-deep-link';
import {
  UNIFIED_SEARCH_V1,
  type UnifiedSearchOpenLocator,
  type UnifiedSearchRequest,
  type UnifiedSearchResult,
} from '@kontourai/station-contracts/unified-search';
import { useUnifiedSearchQuery } from '@kontourai/station-sdk';
import { Field } from '@kontourai/ui/react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { navigationStore } from '../../contexts/navigation-store';
import { openChatsStore } from '../../contexts/open-chats-store';
import { useActiveStationName } from '../../hooks/useActiveStationName';
import { useLinkedPullRequestsPreview } from '../../hooks/useLinkedPullRequestsPreview';
import { isComposingKeyEvent } from '../../lib/isComposingKeyEvent';
import { Button } from '../Button';
import { Dialog } from '../Dialog';
import { StatusChip } from '../StatusChip';
import { Empty, ErrorState, SkeletonBlock } from '../state';
import './WorkspaceSearchPalette.css';
import { ExactMessageInspector } from './ExactMessageInspector';

import {
  type FindFilter,
  GlobalFind,
  type GlobalFindShell,
} from './GlobalFind';

import {
  buildWorkSearchRow,
  type WorkSearchProject,
  workSearchSourceLabel,
} from './work-search-row';

export type { GlobalFindShell } from './GlobalFind';

export default function WorkspaceSearchPalette({
  query,
  onQueryChange,
  onClose,
  onCommands,
  projectId: initialProject,
  initialFilter = 'All',
  projects = [],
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
  projects?: readonly WorkSearchProject[];
}) {
  const [projectId, setProjectId] = useState(initialProject);
  const stationName = useActiveStationName() ?? 'this Station';
  const searchInputId = useId();
  const [filter, setFilter] = useState<FindFilter>(initialFilter);
  const linkedSearch =
    useLinkedPullRequestsPreview() && (filter === 'All' || filter === 'Chats');
  const shellOnly =
    !!find &&
    ((filter === 'Chats' && !linkedSearch) ||
      filter === 'Commands' ||
      query.trimStart().startsWith('>'));
  const scope = useHostRequestAuthorityScope();
  const trimmed = query.trim();
  // A single digit is a PR number only in scopes that include linked chats.
  const singleRef = linkedSearch && /^[1-9]$/.test(trimmed);
  const searchText = singleRef ? `#${trimmed}` : trimmed;
  const searchesStation = !shellOnly && searchText.length >= 2;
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
    const timer = window.setTimeout(() => setDebounced(searchText), 200);
    return () => window.clearTimeout(timer);
  }, [searchText]);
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
  const request = useMemo<UnifiedSearchRequest>(
    () => ({
      version: UNIFIED_SEARCH_V1,
      query: debounced,
      filters: {
        kinds:
          filter === 'Tasks'
            ? ['task']
            : filter === 'Messages'
              ? ['message']
              : filter === 'Chats' || singleRef
                ? ['session']
                : linkedSearch
                  ? ['task', 'message', 'session']
                  : ['task', 'message'],
        ...(projectId ? { projectId } : {}),
      },
    }),
    [debounced, projectId, filter, linkedSearch, singleRef],
  );
  const settled = searchesStation && searchText === debounced;
  const search = useUnifiedSearchQuery(request, {
    requestScope: scope,
    enabled: settled && (!selected || !!find),
  });
  const ready = settled && scope?.isCurrent();
  const rows = ready
    ? (search.data?.results ?? []).filter((row) => {
        if (row.kind !== 'session')
          return request.filters?.kinds?.includes(row.kind);
        return (
          linkedSearch &&
          row.providerId === 'station.linked-pull-requests' &&
          row.owner.kind === 'station' &&
          row.openIntent.kind === 'station-resource' &&
          row.openIntent.resourceKind === 'session' &&
          row.openIntent.resourceId === row.id &&
          (!projectId || row.scope?.projectId === projectId)
        );
      })
    : [];
  const projectMissing =
    search.error &&
    'kind' in search.error &&
    search.error.kind === 'project-not-found';
  const failure =
    ready &&
    (projectMissing ? (
      <ErrorState
        variant="compact"
        title="Can't find that project on this Station."
        action={
          find && (
            <Button variant="ghost" onClick={() => setProjectId(undefined)}>
              Search all projects
            </Button>
          )
        }
      />
    ) : search.isError || search.data?.state === 'unavailable' ? (
      <ErrorState
        variant="compact"
        title={`Couldn't search ${stationName}`}
        action={
          <Button variant="ghost" onClick={() => void search.refetch()}>
            Retry
          </Button>
        }
      />
    ) : null);
  const current = (
    captured: NonNullable<typeof scope>,
    controller: AbortController,
  ) =>
    !controller.signal.aborted &&
    flight.current === controller &&
    captured.isCurrent();
  async function activate(intent: UnifiedSearchResult['openIntent']) {
    if (!scope?.isCurrent() || flight.current) return;
    if (
      linkedSearch &&
      intent.kind === 'station-resource' &&
      intent.resourceKind === 'session'
    )
      return openChat(intent.resourceId);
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
  async function openChat(id: string, attached?: boolean) {
    if (!scope?.isCurrent() || flight.current) return;
    const captured = scope;
    const controller = new AbortController();
    flight.current = controller;
    setOpening(true);
    setNotice(null);
    try {
      if (attached !== false) {
        const { resolveConversationOpen } = await import(
          '@kontourai/station-sdk/conversation-open'
        );
        if (!current(captured, controller)) return;
        const result = await resolveConversationOpen(id, captured.apiBase, {
          requestScope: captured,
          signal: controller.signal,
        });
        if (!current(captured, controller)) return;
        if (result.status !== 'resolved' || result.conversation.id !== id) {
          setNotice('This session is no longer available to read.');
          return;
        }
        if (result.conversation.controlMode === 'read-only-attached') {
          if (find) {
            find.showSession(result.currentSessionId);
            onClose();
          } else {
            // Route navigation also dismisses the Project search dialog.
            navigationStore.navigate(
              surfaceDeepLink({
                surfaceId: 'chat',
                sessionId: result.currentSessionId,
              }),
            );
          }
          return;
        }
        if (attached) {
          setNotice('This session is no longer available to read.');
          return;
        }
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
        pullRequestSearch={linkedSearch}
        searchesStation={searchesStation}
        ready={!!ready}
        search={search}
        searchFailure={failure}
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
        projectId ? 'Search project' : (scopeLabel ?? 'Search this Station')
      }
      returnFocusTarget={returnFocusTarget}
      initialFocusRef={inputRef}
      initialFocusPolicy="always"
      closeLabel="Close search"
      onClose={onClose}
      size="lg"
      subtitle={
        initialFilter !== 'All'
          ? undefined
          : linkedSearch
            ? 'Tasks, messages and linked pull requests'
            : 'Tasks and messages'
      }
      panelClassName="workspace-search"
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
      <div className="workspace-search__field">
        <Field
          label={
            projectId
              ? "Search this project's work"
              : (scopeLabel ?? "Search this Station's work")
          }
          htmlFor={searchInputId}
        >
          <input
            className="control control--input"
            id={searchInputId}
            ref={inputRef}
            type="text"
            placeholder={
              scopeLabel
                ? scopeLabel + '…'
                : linkedSearch
                  ? 'Search work or a pull request…'
                  : 'Search tasks and messages…'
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
              if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault();
                if (!rows.length) return;
                const direction = event.key === 'ArrowDown' ? 1 : -1;
                const next =
                  (Math.min(active, rows.length - 1) +
                    direction +
                    rows.length) %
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
        </Field>
      </div>
      {searchText.length === 1 && (
        <p role="status">Enter at least 2 characters.</p>
      )}
      {notice && <p role="status">{notice}</p>}
      {!scope?.isCurrent() ? (
        <ErrorState
          title="Search unavailable"
          description="Sign in to search Tasks and messages."
        />
      ) : (
        failure ||
        ((ready && search.isFetching) || opening ? (
          <SkeletonBlock
            count={1}
            label={opening ? 'Opening result' : 'Searching this Station'}
          />
        ) : null)
      )}
      {ready &&
        search.data?.sources.map((source) => {
          if (source.state === 'available' && !singleRef) return null;
          return (
            <div
              className="workspace-search__source"
              role="status"
              key={source.providerId}
            >
              {source.state === 'partial' ? (
                <>
                  {workSearchSourceLabel(source.providerId)}{' '}
                  <StatusChip tone="caution">Partial</StatusChip>
                </>
              ) : (
                `${workSearchSourceLabel(source.providerId)}: ${source.state}`
              )}
            </div>
          );
        })}
      {ready &&
        !search.isFetching &&
        rows.length === 0 &&
        !search.isError &&
        search.data?.state === 'complete' && (
          <Empty
            variant="compact"
            label={
              projectId
                ? 'No matching work in this project'
                : 'No matching work on this Station'
            }
          />
        )}
      <div
        className="workspace-search__results"
        id="workspace-search-results"
        role="listbox"
        aria-label="Workspace search results"
      >
        {rows.map((row, index) => {
          const { title, group, detail } = buildWorkSearchRow(
            row,
            projects,
            projectId,
          );
          const selected = index === Math.min(active, rows.length - 1);
          return (
            <button
              type="button"
              className={`menu-row${selected ? ' menu-row--active' : ''}`}
              tabIndex={-1}
              role="option"
              aria-selected={selected}
              id={`workspace-result-${index}`}
              key={row.key}
              disabled={opening}
              onClick={() => void activate(row.openIntent)}
            >
              <span className="workspace-search__result">
                <span>{title}</span>
                <span className="workspace-search__metadata">{group}</span>
                {detail && (
                  <span className="workspace-search__metadata">{detail}</span>
                )}
              </span>
            </button>
          );
        })}
      </div>
    </Dialog>
  );
}
