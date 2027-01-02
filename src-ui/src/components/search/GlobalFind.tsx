import {
  type ConversationPullRequestLinkObservation,
  linkedPullRequestDescription,
  matchLinkedPullRequests,
  pullRequestListWording,
} from '@kontourai/station-contracts/conversation-pull-request-links';
import type {
  UnifiedSearchResponse,
  UnifiedSearchResult,
} from '@kontourai/station-contracts/unified-search';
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
import { useIsMobile } from '../../hooks/useIsMobile';
import { isComposingKeyEvent } from '../../lib/isComposingKeyEvent';
import {
  afterInitialStartup,
  initialStartupIsActive,
} from '../../lib/startup-presentation';
import { Button } from '../Button';
import type { CommandFrecencyEntry } from '../command-frecency';
import {
  ACTIONS_GROUP,
  CHATS_GROUP,
  emptyQueryGroups,
  GO_TO_GROUP,
  leadWithEmptyQueryActions,
  type PaletteCommand,
  rankCommands,
} from '../command-palette-utils';
import { Dialog } from '../Dialog';
import { LinkedPullRequestMark } from '../pull-requests/LinkedPullRequestMark';
import { StatusChip } from '../StatusChip';
import {
  AttachedNotice,
  type AttachedNoticeMessage,
  Empty,
  ErrorState,
  SkeletonBlock,
} from '../state';
import {
  buildWorkSearchRow,
  type WorkSearchProject,
  workSearchProjectName,
  workSearchSourceLabel,
} from './work-search-row';
import '../CommandPalette.css';
import './GlobalFind.css';
import { Keycap } from '../Keycap';

export function SearchSourceWarnings({
  data,
}: {
  data: UnifiedSearchResponse;
}) {
  const warnings = data.sources.filter(
    (source) => source.state !== 'available',
  );
  if (warnings.length)
    return warnings.map((source) => (
      <p
        className="workspace-search__source"
        role="status"
        key={source.providerId}
      >
        {workSearchSourceLabel(source.providerId)}
        {source.state === 'partial' &&
        source.providerId !== 'station.linked-pull-requests' ? (
          <StatusChip tone="caution">Partial</StatusChip>
        ) : (
          `: ${source.state === 'partial' ? 'first results only' : source.state}`
        )}
      </p>
    ));
  switch (data.state) {
    case 'restricted':
      return <p role="status">Access to these results is restricted.</p>;
    case 'stale':
      return <p role="status">Search results may be out of date.</p>;
    case 'partial':
      return <p role="status">Only some results are available.</p>;
    default:
      return null;
  }
}

export interface GlobalFindShell {
  commands: PaletteCommand[];
  openChats: readonly OpenChatIdentity[];
  showSession: (id: string) => void;
  frecency: readonly CommandFrecencyEntry[];
  runCommand: (command: PaletteCommand, options?: { beside?: boolean }) => void;
  ask?: PaletteCommand;
  keyboardLegend?: ReactNode;
  projects: readonly WorkSearchProject[];
  selectedProject?: string | null;
  connectedSearch: () => void;
  notice: string | null;
  settingsState: 'idle' | 'loading' | 'failed';
}
/** Internal key for rows a linked pull request matched; shown by forge. */
const LINKED_PULL_REQUEST_GROUP = 'Linked pull request';
const filters = ['All', 'Chats', 'Tasks', 'Messages', 'Commands'] as const;
export type FindFilter = (typeof filters)[number];
interface Row {
  id: string;
  title: string;
  detail?: string;
  group: string;
  action?: string;
  shortcut?: string;
  kind?: string;
  exactId?: string;
  workMatch?: boolean;
  messageExcerpt?: string;
  secondary?: boolean;
  disabled?: boolean;
  /**
   * Why a command row cannot run here (a pane that needs its layout, a
   * desktop-only setting): shown on the row, and announced when chosen.
   */
  unavailable?: string;
  /** Linked pull requests preview: the chat's linked pull request mark. */
  pullRequest?: { link: ConversationPullRequestLinkObservation; extra: number };
  /** The forge of the linked pull request this row matched (`gitlab`). */
  pullRequestProvider?: string;
  activate: (beside?: boolean) => void;
}

function searchPattern(query: string) {
  return new RegExp(`(${query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi');
}

function highlight(text: string, query: string) {
  if (!query) return text;
  const parts = text.split(searchPattern(query));
  return parts.map((part, index) =>
    index % 2 ? <mark key={index}>{part}</mark> : part,
  );
}

export function searchResultLabel(
  row: Pick<
    Row,
    'title' | 'group' | 'detail' | 'messageExcerpt' | 'pullRequest'
  >,
  needle: string,
  showGroup: boolean,
) {
  if (row.messageExcerpt) {
    // Providers can return 80 characters of context before the match.
    const start = needle
      ? row.messageExcerpt.search(searchPattern(needle))
      : -1;
    const excerpt =
      start > 16 ? `…${row.messageExcerpt.slice(start)}` : row.messageExcerpt;
    return (
      <>
        <span className="global-find__match">{highlight(excerpt, needle)}</span>
        <span className="command-palette__option-label">
          {row.group}
          {!excerpt.startsWith(row.title.replace(/…$/, '')) &&
            ` · ${row.title}`}
        </span>
      </>
    );
  }
  return (
    <span className="command-palette__option-label">
      {highlight(row.title, needle)}
      {showGroup && (
        <small className="global-find__context"> {row.group}</small>
      )}
      {row.pullRequest && (
        <small
          className="global-find__context"
          title={linkedPullRequestDescription(row.pullRequest.link)}
        >
          {' '}
          <LinkedPullRequestMark
            link={row.pullRequest.link}
            extra={row.pullRequest.extra}
          />
          <span className="sr-only">
            {linkedPullRequestDescription(row.pullRequest.link)}
          </span>
        </small>
      )}
      {row.detail && (
        <small className="global-find__context global-find__detail">
          {' '}
          {highlight(row.detail, needle)}
        </small>
      )}
    </span>
  );
}

export function restoreSearchPosition(list: HTMLElement, position: number) {
  list.scrollTop = position;
  list
    .querySelector('[aria-selected="true"]')
    ?.scrollIntoView?.({ block: 'nearest' });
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
  pullRequestSearch,
  searchesStation,
  ready,
  search,
  searchFailure,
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
  pullRequestSearch: boolean;
  searchesStation: boolean;
  ready: boolean;
  search: ReturnType<typeof useUnifiedSearchQuery>;
  searchFailure: ReactNode;
  rows: UnifiedSearchResult[];
  scope: ReturnType<typeof useHostRequestAuthorityScope>;
  opening: boolean;
  notice: string | null;
  activate: (intent: UnifiedSearchResult['openIntent']) => Promise<void>;
  openChat: (id: string, attached: boolean) => Promise<void>;
  inspector: ReactNode;
}) {
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const position = useRef(0);
  const listId = useId();
  const [selected, setSelected] = useState<string | null>(null);
  const [unavailableNotice, setUnavailableNotice] =
    useState<AttachedNoticeMessage | null>(null);
  // Opened while the desktop launch dialog still held focus: search gets it
  // back when startup hands off.
  useLayoutEffect(() => {
    if (initialStartupIsActive())
      return afterInitialStartup(() => input.current?.focus());
  }, []);
  const prefixed = query.trimStart().startsWith('>');
  const kind = prefixed ? 'Commands' : filter;
  const needle = (prefixed ? query.trimStart().slice(1) : query).trim();
  const includesCommands = kind === 'All' || kind === 'Commands';
  const isMobile = useIsMobile();
  const guided = !needle && kind === 'All';
  const wantRecentTasks = !needle && kind === 'Tasks';
  const recent = useTasksQuery(projectId, {
    limit: 4,
    requestScope: scope ?? undefined,
    enabled: !!scope?.isCurrent() && wantRecentTasks && !inspector,
  });
  const wantChats = kind === 'All' || kind === 'Chats';
  // Start with the recent mix. Clearing a search must retain pages already loaded.
  const browsedHistory = useRef(false);
  useLayoutEffect(() => {
    if (wantChats && !guided) browsedHistory.current = true;
  }, [guided, wantChats]);
  const inventory = useConversationInventoryQuery({
    source: guided && !browsedHistory.current ? undefined : 'history',
    readTarget: scope
      ? { targetApiBase: scope.apiBase, requestScope: scope }
      : undefined,
    enabled: !!scope?.isCurrent() && wantChats && !inspector,
    staleTime: 0,
    // Only what was read since it opened is listed, so each opening reads.
    refetchOnMount: 'always',
    retry: false,
    cancelWhenInactive: true,
  });
  const projectName = (id: string) =>
    workSearchProjectName(shell.projects, id) ?? id;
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
  function addCommand(
    command: PaletteCommand,
    group = command.group,
    secondary = false,
  ) {
    candidates.push({
      id: command.id,
      secondary,
      title: command.label,
      detail: command.detail,
      group,
      shortcut: command.shortcut,
      kind: command.kind,
      disabled: command.disabled,
      ...((command.disabled || command.closeOnRun === false) && command.detail
        ? { unavailable: command.detail }
        : {}),
      action: command.disabled
        ? 'Unavailable'
        : group === CHATS_GROUP
          ? 'Open chat'
          : [ACTIONS_GROUP, 'Commands', 'Plugins'].includes(group)
            ? 'Run command'
            : undefined,
      activate: (beside) =>
        beside
          ? shell.runCommand(command, { beside })
          : shell.runCommand(command),
    });
  }
  if (includesCommands || kind === 'Chats') {
    const commands = shell.commands.filter(
      (command) =>
        command.group !== 'Messages' &&
        (kind !== 'Chats' || command.group === CHATS_GROUP) &&
        (!projectId ||
          kind === 'Commands' ||
          openChatByCommand.get(command.id)?.projectSlug === projectId) &&
        (prefixed
          ? command.group === ACTIONS_GROUP
          : kind !== 'Commands' ||
            (command.kind !== 'Project' &&
              ![CHATS_GROUP, 'Agents', 'Skills'].includes(command.group))),
    );
    if (guided) {
      for (const group of emptyQueryGroups(commands)) {
        for (const command of group.commands) addCommand(command, group.label);
      }
    } else if (needle || kind === 'Commands') {
      const ranked = rankCommands(needle, commands, shell.frecency);
      const listed =
        prefixed && !needle ? leadWithEmptyQueryActions(ranked) : ranked;
      listed.forEach((command, index) =>
        addCommand(command, command.group, kind === 'All' && index >= 6),
      );
    }
  }
  if (
    wantChats &&
    scope?.isCurrent() &&
    (inventory.isSuccess || inventory.loadMoreError) &&
    inventory.isFetchedAfterMount
  ) {
    // Linked pull requests preview: a chat also matches by the number,
    // reference, URL or title of a pull request it links.
    const pullRequestMatches = new Map<
      string,
      ConversationPullRequestLinkObservation[]
    >();
    const queryText = needle.toLowerCase();
    const matchesChat = (field?: string) =>
      Boolean(field?.toLowerCase().includes(queryText));
    const chats = (inventory.data ?? [])
      .filter((chat) => {
        if (projectId && chat.projectSlug !== projectId) return false;
        if (!needle) return true;
        if (pullRequestSearch) {
          const matched = matchLinkedPullRequests(needle, chat.pullRequests);
          if (matched.length) {
            pullRequestMatches.set(chat.id, matched);
            return true;
          }
        }
        return [
          chat.title,
          chat.agentSlug,
          chat.observedWorkspace?.branch,
        ].some(matchesChat);
      })
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    const recentPreview = guided;
    moreRecentChats = recentPreview && (chats.length > 4 || inventory.hasMore);
    for (const chat of recentPreview ? chats.slice(0, 4) : chats) {
      const matchedPullRequest = pullRequestMatches.get(chat.id)?.[0];
      const shownPullRequest =
        matchedPullRequest ??
        (pullRequestSearch ? chat.pullRequests?.[0] : undefined);
      candidates.push({
        id: openChatCommand.get(chat.id) ?? `conversation:${chat.id}`,
        title: chat.title || chat.agentSlug,
        group: matchedPullRequest ? LINKED_PULL_REQUEST_GROUP : CHATS_GROUP,
        ...(matchedPullRequest
          ? { pullRequestProvider: matchedPullRequest.provider }
          : {}),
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
            : needle && matchesChat(chat.observedWorkspace?.branch)
              ? chat.observedWorkspace?.branch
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
    if (row.kind === 'session') {
      if (wantChats && pullRequestSearch) {
        candidates.push({
          id: openChatCommand.get(row.id) ?? `conversation:${row.id}`,
          title: row.title,
          detail: row.snippet,
          group: LINKED_PULL_REQUEST_GROUP,
          ...(row.provider ? { pullRequestProvider: row.provider } : {}),
          action: 'Open chat',
          activate: () => void activate(row.openIntent),
        });
      }
      continue;
    }
    candidates.push({
      ...buildWorkSearchRow(row, shell.projects, projectId),
      workMatch: true,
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
    if (row.group === LINKED_PULL_REQUEST_GROUP) return 1;
    if (normalized && title === normalized) return 1;
    if (normalized && title.includes(normalized)) return 2;
    if (row.workMatch) return 3;
    return row.secondary ? 5 : 4;
  }
  candidates.sort((a, b) => tier(a) - tier(b));
  const byId = new Map<string, Row>();
  for (const row of candidates) {
    const previous = byId.get(row.id);
    if (
      !previous ||
      (row.group === LINKED_PULL_REQUEST_GROUP && previous.group !== row.group)
    )
      byId.set(row.id, row);
  }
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
  // #4834: the rows a linked pull request matched name what they link —
  // "Linked merge request(s)", "Linked pull request(s)", or, holding both,
  // "Linked pull and merge requests". A row from an older Station names no
  // forge and does not decide.
  const linked = visible.filter(
    (row) => row.group === LINKED_PULL_REQUEST_GROUP,
  );
  if (linked.length) {
    const wording = pullRequestListWording(
      linked.flatMap(({ pullRequestProvider: provider }) =>
        provider ? [{ provider }] : [],
      ),
    );
    const label = `Linked ${linked.length === 1 ? wording.noun : wording.plural}`;
    for (const [index, row] of visible.entries())
      if (row.group === LINKED_PULL_REQUEST_GROUP)
        visible[index] = { ...row, group: label };
  }
  const hasMatches = visible.length > 0;
  const ask =
    kind === 'All' &&
    needle &&
    !hasMatches &&
    shell.settingsState === 'idle' &&
    !inventory.isFetching &&
    (!searchesStation || (ready && !search.isFetching))
      ? shell.ask
      : undefined;
  if (ask) {
    visible.push({
      id: ask.id,
      title: ask.label,
      detail: ask.detail,
      group: ask.group,
      shortcut: ask.shortcut,
      activate: () => shell.runCommand(ask),
    });
  }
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
      restoreSearchPosition(list.current, position.current);
      restore.current = false;
    }
    ordering.current = { key: orderKey, ids: visible.map((row) => row.id) };
  });
  const optionId = (id: string) => listId + encodeURIComponent(id);
  function reset() {
    setUnavailableNotice(null);
    setSelected(null);
    position.current = 0;
    if (list.current) list.current.scrollTop = 0;
  }
  function open(row: Row, beside = false) {
    if (opening) return;
    if (row.disabled) {
      setSelected(row.id);
      setUnavailableNotice((last) => ({
        tone: 'info',
        text: `${row.title}: ${row.unavailable ?? 'Unavailable here.'}`,
        attempt: (last?.attempt ?? 0) + 1,
      }));
      return;
    }
    setUnavailableNotice(null);
    setSelected(row.id);
    position.current = list.current?.scrollTop ?? 0;
    row.activate(beside);
  }
  if (inspector) return inspector;
  const workPending = searchesStation && (!ready || search.isFetching);
  const chatsComplete =
    inventory.isSuccess &&
    inventory.isFetchedAfterMount &&
    !inventory.isFetching &&
    !inventory.hasMore &&
    !inventory.partial;
  const showEmpty =
    needle &&
    !hasMatches &&
    (kind === 'Chats'
      ? chatsComplete &&
        (!pullRequestSearch ||
          !searchesStation ||
          (ready && !search.isFetching && search.data?.state === 'complete'))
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
      title={projectId ? 'Search project' : 'Search this Station'}
      closeLabel="Close search"
      onClose={onClose}
      initialFocusRef={input}
      initialFocusPolicy="always"
      size="lg"
      overlayClassName="global-find__overlay responsive-sheet"
      panelClassName="global-find"
      footer={shell.keyboardLegend}
    >
      <input
        ref={input}
        className="global-find__field"
        type="text"
        role="combobox"
        aria-label="Search"
        placeholder="Search or run a command"
        value={query}
        aria-controls={listId}
        aria-expanded="true"
        aria-activedescendant={active ? optionId(active.id) : undefined}
        onChange={(event) => {
          reset();
          onQuery(event.target.value);
        }}
        onKeyDown={(event) => {
          if (opening || isComposingKeyEvent(event)) return;
          if (event.key === 'Enter' && active) {
            event.preventDefault();
            open(active, event.metaKey || event.ctrlKey);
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
            setUnavailableNotice(null);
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
          <option value="">All projects</option>
          {[...projectChoices].map((id) => (
            <option key={id} value={id}>
              {projectName(id)}
            </option>
          ))}
        </Select>
      )}
      <AttachedNotice notice={unavailableNotice} />
      {shell.notice && <p role="status">{shell.notice}</p>}
      {notice && <p role="status">{notice}</p>}
      {(opening || (workPending && scope?.isCurrent())) && (
        <SkeletonBlock
          count={1}
          label={
            opening
              ? 'Opening result'
              : kind === 'Chats'
                ? 'Searching linked pull requests'
                : 'Searching Tasks and messages'
          }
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
      {searchFailure}
      {wantChats && inventory.isFetching && (
        <SkeletonBlock count={1} label="Loading chats" />
      )}
      {wantChats && inventory.isError && (
        <ErrorState
          title={
            inventory.loadMoreError
              ? "Couldn't load older chats"
              : 'Chats unavailable'
          }
          action={
            <Button
              onClick={() =>
                void (inventory.loadMoreError
                  ? inventory.loadMore()
                  : inventory.refetch())
              }
            >
              Retry chats
            </Button>
          }
        />
      )}
      {wantChats && inventory.partial && (
        <StatusChip role="status" tone="caution">
          Partial chat history
        </StatusChip>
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
      {wantChats &&
        inventory.hasMore &&
        !inventory.loadMoreError &&
        !moreRecentChats && (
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
      {ready && search.data && <SearchSourceWarnings data={search.data} />}
      {((!needle && kind === 'Messages') ||
        (needle.length === 1 &&
          !searchesStation &&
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
      <ul
        ref={list}
        id={listId}
        // biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: listbox options follow the focused combobox.
        role="listbox"
        aria-label="Search results"
        className="command-palette__results global-find__results"
        onScroll={(event) => {
          if (!restore.current) {
            position.current = event.currentTarget.scrollTop;
            if (active && position.current > 0)
              setSelected((current) => current ?? active.id);
          }
        }}
      >
        {(guided
          ? [GO_TO_GROUP, ACTIONS_GROUP, CHATS_GROUP]
          : [prefixed ? ACTIONS_GROUP : '']
        ).map((label) => {
          const section = guided
            ? visible.filter((row) => row.group === label)
            : visible;
          if (!section.length) return null;
          const columns = guided && !isMobile && label !== CHATS_GROUP;
          return (
            <li key={label} role="presentation">
              {label && (
                <div className="command-palette__group-label">{label}</div>
              )}
              <ul
                role="presentation"
                className={`command-palette__group-rows${columns ? ' command-palette__group-rows--columns' : ''}`}
              >
                {section.map((row) => (
                  // biome-ignore lint/a11y/useKeyWithClickEvents: Enter is handled on the focused combobox.
                  // biome-ignore lint/a11y/useFocusableInteractive: aria-activedescendant keeps focus on the combobox.
                  <li
                    className={`command-palette__option${active?.id === row.id ? ' command-palette__option--active' : ''}`}
                    key={row.id}
                    id={optionId(row.id)}
                    // biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: listbox option.
                    role="option"
                    aria-selected={active?.id === row.id}
                    aria-disabled={row.disabled || opening || undefined}
                    onClick={() => open(row)}
                  >
                    {searchResultLabel(
                      row,
                      needle,
                      !guided && !prefixed && row.id !== ask?.id,
                    )}
                    {row.unavailable && (
                      <small className="global-find__context global-find__unavailable">
                        {' '}
                        {row.unavailable}
                      </small>
                    )}
                    {row.shortcut && shell.keyboardLegend ? (
                      <Keycap>{row.shortcut}</Keycap>
                    ) : (guided ? row.kind : (row.action ?? row.kind)) ? (
                      <span className="command-palette__option-group">
                        {guided ? row.kind : (row.action ?? row.kind)}
                      </span>
                    ) : null}
                  </li>
                ))}
              </ul>
            </li>
          );
        })}
      </ul>
      {!projectId && kind === 'Messages' && (
        <Button variant="secondary" onClick={shell.connectedSearch}>
          Search connected Stations
        </Button>
      )}
    </Dialog>
  );
}
