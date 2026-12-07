import type { ConversationPullRequestLinkObservation } from '@kontourai/station-contracts/conversation-pull-request-links';
import type { UnifiedSearchResult } from '@kontourai/station-contracts/unified-search';
import {
  useConversationInventoryQuery,
  useTasksQuery,
  type useUnifiedSearchQuery,
} from '@kontourai/station-sdk';
import { Select } from '@kontourai/ui/react';
import {
  type ReactNode,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import type { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import type { OpenChatIdentity } from '../../contexts/open-chats-store';
import { useLinkedPullRequestsPreview } from '../../hooks/useLinkedPullRequestsPreview';
import { isComposingKeyEvent } from '../../lib/isComposingKeyEvent';
import { Button } from '../Button';
import type { CommandFrecencyEntry } from '../command-frecency';
import {
  EMPTY_QUERY_SUGGESTION_IDS,
  type PaletteCommand,
  rankCommands,
} from '../command-palette-utils';
import { Dialog } from '../Dialog';
import { LinkedPullRequestMark } from '../pull-requests/LinkedPullRequestMark';
import {
  linkedPullRequestDescription,
  matchLinkedPullRequests,
} from '../pull-requests/linked-pull-request-search';
import { Empty, ErrorState, SkeletonBlock } from '../state';
import './GlobalFind.css';

export interface GlobalFindShell {
  commands: PaletteCommand[];
  openChats: readonly OpenChatIdentity[];
  showSession: (id: string) => void;
  frecency: readonly CommandFrecencyEntry[];
  runCommand: (command: PaletteCommand) => void;
  projects: readonly { slug: string; name?: string }[];
  selectedProject?: string | null;
  connectedSearch: () => void;
  notice: string | null;
  settingsState: 'idle' | 'loading' | 'failed';
}
const filters = ['All', 'Chats', 'Tasks', 'Messages', 'Commands'] as const;
export type FindFilter = (typeof filters)[number];
interface Row {
  id: string;
  title: string;
  detail?: string;
  group: string;
  action: string;
  exactId?: string;
  workMatch?: boolean;
  secondary?: boolean;
  disabled?: boolean;
  /** Linked pull requests preview: the chat's linked pull request mark. */
  pullRequest?: { link: ConversationPullRequestLinkObservation; extra: number };
  activate: () => void;
}

function highlight(text: string, query: string) {
  if (!query) return text;
  const pattern = new RegExp(
    `(${query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`,
    'gi',
  );
  return text
    .split(pattern)
    .map((part, index) => (index % 2 ? <mark key={index}>{part}</mark> : part));
}

export function GlobalFind({
  shell,
  query,
  onQuery,
  onClose,
  projectId,
  onProject,
  filter,
  onFilter,
  ready,
  search,
  rows,
  scope,
  opening,
  notice,
  activate,
  openChat,
  inspector,
}: {
  shell: GlobalFindShell;
  query: string;
  onQuery: (value: string) => void;
  onClose: () => void;
  projectId?: string;
  onProject: (id?: string) => void;
  filter: FindFilter;
  onFilter: (filter: FindFilter) => void;
  ready: boolean;
  search: ReturnType<typeof useUnifiedSearchQuery>;
  rows: UnifiedSearchResult[];
  scope: ReturnType<typeof useHostRequestAuthorityScope>;
  opening: boolean;
  notice: string | null;
  activate: (intent: UnifiedSearchResult['openIntent']) => Promise<void>;
  openChat: (id: string, attached: boolean) => Promise<void>;
  inspector: ReactNode;
}) {
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const position = useRef(0);
  const listId = useId();
  const [selected, setSelected] = useState<string | null>(null);
  const prefixed = query.trimStart().startsWith('>');
  const kind = prefixed ? 'Commands' : filter;
  const needle = (prefixed ? query.trimStart().slice(1) : query).trim();
  const includesCommands = kind === 'All' || kind === 'Commands';
  const wantRecentTasks = !needle && (kind === 'Tasks' || kind === 'All');
  const recent = useTasksQuery(projectId, {
    limit: 4,
    requestScope: scope ?? undefined,
    enabled: !!scope?.isCurrent() && wantRecentTasks && !inspector,
  });
  const wantChats = kind === 'All' || kind === 'Chats';
  const pullRequestSearch = useLinkedPullRequestsPreview();
  const inventory = useConversationInventoryQuery({
    readTarget: scope
      ? { targetApiBase: scope.apiBase, requestScope: scope }
      : undefined,
    enabled: !!scope?.isCurrent() && wantChats && !inspector,
    staleTime: 0,
    retry: false,
    cancelWhenInactive: true,
  });
  const projectName = (id: string) =>
    shell.projects.find((project) => project.slug === id)?.name || id;
  const projectChoices = new Set(shell.projects.map((project) => project.slug));
  if (projectId) projectChoices.add(projectId);
  if (shell.selectedProject) projectChoices.add(shell.selectedProject);
  const candidates: Row[] = [];
  let moreRecentChats = false;
  const openChatByCommand = new Map(
    shell.openChats.map((chat) => [`chat:${chat.sessionId}`, chat]),
  );
  const openChatCommand = new Map(
    shell.openChats.map((chat) => [
      chat.conversationId || chat.sessionId,
      `chat:${chat.sessionId}`,
    ]),
  );
  const addCommand = (command: PaletteCommand, secondary = false) => {
    candidates.push({
      id: command.id,
      secondary,
      title: command.label,
      detail: command.detail || command.shortcut,
      group: command.group,
      disabled: command.disabled,
      action: command.disabled
        ? 'Unavailable'
        : command.group === 'Chats'
          ? 'Open chat'
          : command.group === 'Commands' ||
              command.group === 'Actions' ||
              command.group === 'Plugins'
            ? 'Run command'
            : 'Open',
      activate: () => shell.runCommand(command),
    });
  };
  if (includesCommands || kind === 'Chats') {
    const commands = shell.commands.filter(
      (command) =>
        command.group !== 'Messages' &&
        (kind !== 'Chats' || command.group === 'Chats') &&
        (!projectId ||
          kind === 'Commands' ||
          openChatByCommand.get(command.id)?.projectSlug === projectId) &&
        (kind !== 'Commands' ||
          !['Projects', 'Chats', 'Agents', 'Skills'].includes(command.group)),
    );
    if (needle || kind === 'Commands') {
      const ranked = rankCommands(needle, commands, shell.frecency);
      ranked.forEach((command, index) =>
        addCommand(command, kind === 'All' && index >= 6),
      );
    } else {
      for (const id of EMPTY_QUERY_SUGGESTION_IDS.slice(0, 3)) {
        const command = commands.find(
          (item) => item.id === id && !item.disabled,
        );
        if (command) addCommand(command);
      }
    }
  }
  if (
    wantChats &&
    scope?.isCurrent() &&
    inventory.isSuccess &&
    inventory.isFetchedAfterMount
  ) {
    // Linked pull requests preview: a chat also matches by the number,
    // reference, URL or title of a pull request it links.
    const pullRequestMatches = new Map<
      string,
      ConversationPullRequestLinkObservation[]
    >();
    const chats = (inventory.data ?? [])
      .filter((chat) => {
        if (projectId && chat.projectSlug !== projectId) return false;
        if (!needle) return true;
        if (
          (chat.title || chat.agentSlug)
            .toLowerCase()
            .includes(needle.toLowerCase())
        )
          return true;
        if (!pullRequestSearch) return false;
        const matched = matchLinkedPullRequests(needle, chat.pullRequests);
        if (matched.length) pullRequestMatches.set(chat.id, matched);
        return matched.length > 0;
      })
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    const recentPreview = kind === 'All' && !needle;
    moreRecentChats = recentPreview && (chats.length > 4 || inventory.hasMore);
    for (const chat of recentPreview ? chats.slice(0, 4) : chats) {
      const matchedPullRequest = pullRequestMatches.get(chat.id)?.[0];
      const shownPullRequest =
        matchedPullRequest ??
        (pullRequestSearch ? chat.pullRequests?.[0] : undefined);
      candidates.push({
        id: openChatCommand.get(chat.id) ?? `conversation:${chat.id}`,
        title: chat.title || chat.agentSlug,
        group: matchedPullRequest
          ? 'Linked pull request'
          : needle
            ? 'Chats'
            : 'Recent chats',
        ...(shownPullRequest
          ? {
              pullRequest: {
                link: shownPullRequest,
                extra: (chat.pullRequests?.length ?? 1) - 1,
              },
            }
          : {}),
        detail:
          matchedPullRequest?.status.state === 'current'
            ? matchedPullRequest.status.title
            : chat.projectSlug && projectName(chat.projectSlug),
        action:
          chat.controlMode === 'read-only-attached'
            ? 'Read session'
            : 'Open chat',
        activate: () =>
          void openChat(chat.id, chat.controlMode === 'read-only-attached'),
      });
    }
  }
  if (wantRecentTasks && scope?.isCurrent()) {
    for (const task of recent.data ?? []) {
      candidates.push({
        id: `task:${task.id}`,
        title: task.title,
        detail: projectName(task.projectId),
        group: 'Recent Tasks',
        action: 'Open Task',
        activate: () =>
          void activate({
            kind: 'task',
            taskId: task.id,
            projectId: task.projectId,
          }),
      });
    }
  }
  for (const row of rows) {
    candidates.push({
      id: row.key,
      workMatch: true,
      exactId:
        row.openIntent.kind === 'task' ? row.openIntent.taskId : undefined,
      title: row.title,
      detail: row.snippet,
      group: [
        row.kind === 'message' ? 'Message' : 'Task',
        row.scope?.projectId && projectName(row.scope.projectId),
        row.currentness.state !== 'current' && row.currentness.state,
      ]
        .filter(Boolean)
        .join(' · '),
      action: row.kind === 'message' ? 'Read matched message' : 'Open Task',
      activate: () => void activate(row.openIntent),
    });
  }
  // Results from slower sources join below the rows already on screen.
  const ordering = useRef<{ key: string; ids: string[] }>({ key: '', ids: [] });
  const orderKey = JSON.stringify([query, kind, projectId]);
  // Immediate shell actions remain available while the Station finds work.
  // Before interaction, an exact Task ID or title leads weaker shell matches.
  const normalized = needle.toLowerCase();
  function tier(row: Row) {
    if (normalized && row.exactId?.toLowerCase() === normalized) return 0;
    const title = row.title.toLowerCase();
    if (normalized && title === normalized) return 1;
    if (normalized && title.includes(normalized)) return 2;
    if (row.workMatch) return 3;
    return row.secondary ? 5 : 4;
  }
  candidates.sort((a, b) => tier(a) - tier(b));
  const byId = new Map<string, Row>();
  for (const row of candidates) if (!byId.has(row.id)) byId.set(row.id, row);
  const visible: Row[] = [];
  if (selected !== null && ordering.current.key === orderKey) {
    for (const id of ordering.current.ids) {
      const row = byId.get(id);
      if (row) {
        visible.push(row);
        byId.delete(id);
      }
    }
  }
  visible.push(...byId.values());
  const active = visible.find((row) => row.id === selected) ?? visible[0];
  const inspecting = !!inspector;
  const restore = useRef(false);
  useLayoutEffect(() => {
    if (inspecting) {
      restore.current = true;
      return;
    }
    if (
      restore.current &&
      list.current &&
      visible.some((row) => row.id === selected)
    ) {
      list.current.scrollTop = position.current;
      restore.current = false;
    }
    ordering.current = { key: orderKey, ids: visible.map((row) => row.id) };
  });
  const optionId = (id: string) => listId + encodeURIComponent(id);
  function reset() {
    setSelected(null);
    position.current = 0;
    if (list.current) list.current.scrollTop = 0;
  }
  function open(row: Row) {
    if (opening || row.disabled) return;
    setSelected(row.id);
    position.current = list.current?.scrollTop ?? 0;
    row.activate();
  }
  if (inspector) return inspector;
  const workPending =
    kind !== 'Commands' &&
    kind !== 'Chats' &&
    needle.length >= 2 &&
    (!ready || search.isFetching);
  const chatsComplete =
    inventory.isSuccess &&
    inventory.isFetchedAfterMount &&
    !inventory.isFetching &&
    !inventory.hasMore;
  const showEmpty =
    needle &&
    !visible.length &&
    (kind === 'Chats'
      ? chatsComplete
      : kind === 'Commands'
        ? shell.settingsState === 'idle'
        : (kind !== 'All' ||
            (chatsComplete && (projectId || shell.settingsState === 'idle'))) &&
          ready &&
          !search.isError &&
          !search.isFetching &&
          search.data?.state === 'complete');
  return (
    <Dialog
      title={projectId ? 'Search Project' : 'Search this Station'}
      closeLabel="Close search"
      onClose={onClose}
      initialFocusRef={input}
      initialFocusPolicy="always"
      size="lg"
      panelClassName="global-find"
    >
      <input
        ref={input}
        className="global-find__field"
        type="text"
        role="combobox"
        aria-label="Search"
        placeholder="Search or jump to…"
        value={query}
        aria-controls={listId}
        aria-expanded="true"
        aria-activedescendant={active ? optionId(active.id) : undefined}
        onChange={(event) => {
          reset();
          onQuery(event.target.value);
        }}
        onKeyDown={(event) => {
          if (isComposingKeyEvent(event)) return;
          if (event.key === 'Enter' && active) {
            event.preventDefault();
            open(active);
          }
          if (
            (event.key === 'ArrowDown' || event.key === 'ArrowUp') &&
            visible.length
          ) {
            event.preventDefault();
            const index = visible.findIndex((item) => item.id === active?.id);
            const next =
              visible[
                (index + (event.key === 'ArrowDown' ? 1 : visible.length - 1)) %
                  visible.length
              ];
            setSelected(next.id);
            document
              .getElementById(optionId(next.id))
              ?.scrollIntoView?.({ block: 'nearest' });
          }
        }}
      />
      <fieldset className="global-find__filters" aria-label="Result type">
        {filters.map((value) => (
          <Button
            variant="secondary"
            key={value}
            aria-pressed={kind === value}
            onClick={() => {
              reset();
              if (prefixed) onQuery(needle);
              onFilter(value);
              input.current?.focus();
            }}
          >
            {value}
          </Button>
        ))}
      </fieldset>
      {projectChoices.size > 0 && (
        <Select
          aria-label="Project scope"
          value={projectId ?? ''}
          onChange={(event) => {
            reset();
            onProject(event.currentTarget.value || undefined);
          }}
        >
          <option value="">All Projects</option>
          {[...projectChoices].map((id) => (
            <option key={id} value={id}>
              {projectName(id)}
            </option>
          ))}
        </Select>
      )}
      {shell.notice && <p role="status">{shell.notice}</p>}
      {notice && <p role="status">{notice}</p>}
      {(opening || (workPending && scope?.isCurrent())) && (
        <SkeletonBlock
          count={1}
          label={opening ? 'Opening result' : 'Searching Tasks and messages'}
        />
      )}
      {includesCommands && needle && shell.settingsState !== 'idle' && (
        <p role="status">
          {shell.settingsState === 'loading'
            ? 'Loading Settings commands…'
            : 'Settings commands unavailable.'}
        </p>
      )}
      {kind !== 'Commands' && !scope?.isCurrent() && (
        <ErrorState
          title="Work search unavailable"
          description="Sign in to search Tasks and messages."
        />
      )}
      {ready && (search.isError || search.data?.state === 'unavailable') && (
        <ErrorState
          title="Work search unavailable"
          action={
            <Button onClick={() => void search.refetch()}>Retry search</Button>
          }
        />
      )}
      {wantChats && inventory.isFetching && (
        <SkeletonBlock count={1} label="Loading chats" />
      )}
      {wantChats && inventory.isError && (
        <ErrorState
          title="Chats unavailable"
          action={
            <Button onClick={() => void inventory.refetch()}>
              Retry chats
            </Button>
          }
        />
      )}
      {moreRecentChats && (
        <Button
          variant="secondary"
          onClick={() => {
            reset();
            onFilter('Chats');
            input.current?.focus();
          }}
        >
          Show all chats
        </Button>
      )}
      {wantChats && inventory.hasMore && !moreRecentChats && (
        <Button
          variant="secondary"
          disabled={inventory.isFetching}
          onClick={() => void inventory.fetchNextPage()}
        >
          Load more chats
        </Button>
      )}
      {wantRecentTasks && recent.isError && (
        <ErrorState
          title="Recent Tasks unavailable"
          action={<Button onClick={() => void recent.refetch()}>Retry</Button>}
        />
      )}
      {wantRecentTasks && recent.isFetching && (
        <SkeletonBlock count={1} label="Loading recent Tasks" />
      )}
      {ready &&
        search.data &&
        !search.data.sources.length &&
        ['restricted', 'partial', 'stale'].includes(search.data.state) && (
          <p role="status">
            {search.data.state === 'restricted'
              ? 'Access to these results is restricted.'
              : search.data.state === 'stale'
                ? 'Search results may be out of date.'
                : 'Only some results are available.'}
          </p>
        )}
      {ready &&
        search.data?.sources
          .filter((source) => source.state !== 'available')
          .map((source) => (
            <p role="status" key={source.providerId}>
              {source.providerId === 'station.tasks' ? 'Tasks' : 'Messages'}:{' '}
              {source.state === 'partial' ? 'first results only' : source.state}
            </p>
          ))}
      {((!needle && kind === 'Messages') ||
        (needle.length === 1 &&
          (kind === 'Messages' || kind === 'Tasks' || kind === 'All'))) && (
        <p role="status">
          Enter at least two characters to search Tasks and messages.
        </p>
      )}
      {!needle &&
        !visible.length &&
        ((kind === 'Tasks' && recent.isSuccess && !recent.isFetching) ||
          (kind === 'Chats' && chatsComplete)) && (
          <Empty
            variant="compact"
            label={kind === 'Tasks' ? 'No recent Tasks' : 'No recent chats'}
          />
        )}
      {showEmpty && <Empty variant="compact" label="No matches" />}
      <div
        ref={list}
        id={listId}
        role="listbox"
        aria-label="Search results"
        className="global-find__results"
        onScroll={(event) => {
          if (!restore.current) {
            position.current = event.currentTarget.scrollTop;
            if (active && position.current > 0)
              setSelected((current) => current ?? active.id);
          }
        }}
      >
        {visible.map((row) => (
          <Button
            variant="secondary"
            className="global-find__row"
            key={row.id}
            id={optionId(row.id)}
            role="option"
            aria-selected={active?.id === row.id}
            aria-disabled={row.disabled || opening || undefined}
            disabled={row.disabled || opening}
            tabIndex={-1}
            onClick={() => open(row)}
          >
            <span className="global-find__copy">
              <small>{row.group}</small>
              <strong>{highlight(row.title, needle)}</strong>
              {row.detail || row.pullRequest ? (
                <span className="global-find__detail">
                  {row.pullRequest && (
                    <>
                      <LinkedPullRequestMark
                        link={row.pullRequest.link}
                        extra={row.pullRequest.extra}
                      />
                      <span className="sr-only">
                        Linked pull request{' '}
                        {linkedPullRequestDescription(row.pullRequest.link)}
                      </span>
                    </>
                  )}
                  {row.detail && highlight(row.detail, needle)}
                </span>
              ) : null}
            </span>
            <span className="global-find__action">{row.action}</span>
          </Button>
        ))}
      </div>
      {!projectId && kind === 'Messages' && (
        <Button variant="secondary" onClick={shell.connectedSearch}>
          Search connected Stations
        </Button>
      )}
    </Dialog>
  );
}
