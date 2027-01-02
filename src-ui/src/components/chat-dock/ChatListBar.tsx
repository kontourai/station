import {
  INBOX_SCOPE_CURRENT_PROJECT,
  type InboxStatusFilter,
} from '@kontourai/station-contracts/device-settings';
import { type KeyboardEvent, useEffect, useRef } from 'react';
import { useChatWorkspacePreview } from '../../app-shell/chat-workspace-preview';
import { useOptionalShortcutRegistry } from '../../contexts/KeyboardShortcutsContext';
import { ActionOverflowMenu, type OverflowAction } from '../ActionOverflowMenu';
import { CloseGlyph, glyph, SearchGlyph } from '../icons/Glyph';
import { useChatRowDetailActions } from '../inbox-row/ChatRowDetails';
import { Keycap } from '../Keycap';
import { NewChatAction } from '../NewChatAction';
import { type ListRefresh, ListRefreshStatus } from '../refresh/ListRefresh';
import type { UpdatingSource } from '../refresh/updatingSource';
import { pullRequestFilters, type useInboxScope } from './InboxScopeFilter';
import { INBOX_STATUS_LABELS, INBOX_STATUSES } from './useInboxPanelController';
import './ChatListBar.css';

const FilterGlyph = glyph('M2 4h12M4 8h8m-6 4h4');

type Scope = ReturnType<typeof useInboxScope>;
/** The status filter, where the list has one (the Chats page). */
export interface ChatListStatus {
  value: InboxStatusFilter;
  onChange: (value: InboxStatusFilter) => void;
}

/**
 * What hides chats from the list right now, in the words on the chip. A sort
 * hides nothing, so it is not one. Undefined: the list shows everything.
 */
function activeFilter(
  scope: Scope,
  status?: ChatListStatus,
): string | undefined {
  const names: string[] = [];
  if (scope.effectiveValue !== 'all')
    names.push(
      scope.projectChoices.get(scope.effectiveValue)?.label ??
        scope.options.get(scope.effectiveValue) ??
        scope.options.get(scope.value) ??
        'Filtered',
    );
  if (scope.pullRequestFilter && scope.pullRequestFilter !== 'priority')
    names.push(
      pullRequestFilters.find(({ value }) => value === scope.pullRequestFilter)
        ?.label ?? 'Pull requests',
    );
  if (status && status.value !== 'All statuses')
    names.push(INBOX_STATUS_LABELS[status.value]);
  return names.length > 1 ? `${names.length} filters` : names[0];
}

/**
 * A Project's own name, with its Station only where there are several. The
 * page's own Project is there twice, followed and pinned, so the pinned one
 * says "Always".
 */
function scopeLabel(scope: Scope, value: string, label: string): string {
  const project = scope.projectChoices.get(value);
  if (!project) return label;
  const name =
    scope.stationCount > 1
      ? `${project.label} · ${scope.options.get(project.station)}`
      : project.label;
  return value === scope.pageProject ? `Always ${name}` : name;
}

/** Shows every chat again, whichever filter hid some. */
export function clearChatListFilters(scope: Scope, status?: ChatListStatus) {
  status?.onChange('All statuses');
  scope.setPullRequestFilter('');
  scope.onChange('all');
}

/** Chats that need the person but a filter hides, with the way back. */
export function ChatListHiddenNote({
  count,
  onShow,
}: {
  count: number;
  onShow: () => void;
}) {
  const needs = count === 1 ? 'needs you' : 'need you';
  return (
    <button
      type="button"
      className="chat-list-hidden-note"
      aria-label={`${count} more ${needs} outside this filter. Show all chats`}
      onClick={onShow}
    >
      {count} more <span>{needs} </span>· Show
    </button>
  );
}

/**
 * The desktop chat list's one line of controls: search with the filter inside
 * it, and New chat. The filter is a small icon until it hides something; then
 * it is a chip that names what is shown and one press takes off. Everything
 * else the list can do is in the filter's menu. The field and the button keep
 * their size in every state, so nothing moves when a filter goes on.
 */
export function ChatListBar({
  viewChoice,
  scope,
  status,
  query,
  onQuery,
  focusRequest,
  onFocused,
  onEnterList,
  onNewChat,
  sources = [],
  refresh,
  updating,
}: {
  viewChoice?: React.ReactNode;
  scope: Scope;
  status?: ChatListStatus;
  query: string;
  onQuery: (query: string) => void;
  /** Something (⌘O) asked for the cursor here; answered by `onFocused`. */
  focusRequest?: boolean;
  onFocused?: () => void;
  /** Arrow down from the field goes to the first chat. */
  onEnterList: () => void;
  onNewChat?: (opener: HTMLButtonElement) => void;
  /** Chats that live elsewhere (see `useChatListSources`). */
  sources?: { key: string; label: string; onSelect: () => void }[];
  refresh?: ListRefresh;
  updating: boolean | UpdatingSource;
}) {
  const shortcut =
    useOptionalShortcutRegistry()?.getDisplay('dock.openConversation') ?? '';
  // With the Chat workspace, the shortcut opens its own window, not this field.
  const { enabled: sidebarSearch } = useChatWorkspacePreview();
  const rowDetails = useChatRowDetailActions();
  const filter = activeFilter(scope, status);
  const follows = scope.value === INBOX_SCOPE_CURRENT_PROJECT;
  const shown = follows && scope.followPageHidden ? 'all' : scope.value;
  const actions: OverflowAction[] = [
    ...[...scope.options]
      .filter(
        ([value]) =>
          value !== INBOX_SCOPE_CURRENT_PROJECT || !scope.followPageHidden,
      )
      .map(([value, label], index) => ({
        key: `scope-${value}`,
        label: scopeLabel(scope, value, label),
        heading: index === 0 ? 'Show' : undefined,
        checked: shown === value,
        exclusive: true,
        onSelect: () => scope.onChange(value),
      })),
    ...(scope.showPullRequestFilter
      ? pullRequestFilters.map(({ value, label }, index) => ({
          key: `pull-request-${value || 'all'}`,
          label,
          heading: index === 0 ? 'Pull requests' : undefined,
          separatorBefore: index === 0,
          checked: scope.pullRequestFilter === value,
          exclusive: true,
          onSelect: () => scope.setPullRequestFilter(value),
        }))
      : []),
    ...(status
      ? INBOX_STATUSES.map((value, index) => ({
          key: `status-${value}`,
          label: INBOX_STATUS_LABELS[value],
          heading: index === 0 ? 'Status' : undefined,
          separatorBefore: index === 0,
          checked: status.value === value,
          exclusive: true,
          onSelect: () => status.onChange(value),
        }))
      : []),
    ...rowDetails,
    ...sources.filter((source) => source.key === 'review'),
    ...sources
      .filter((source) => source.key !== 'review')
      .map((source, index) => ({
        ...source,
        heading: index === 0 ? 'Other chats' : undefined,
        separatorBefore: index === 0,
      })),
    ...(refresh
      ? [
          {
            key: 'refresh',
            label: 'Refresh chats',
            separatorBefore: true,
            onSelect: () => void refresh.run(true),
          },
        ]
      : []),
  ];
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!focusRequest) return;
    input.current?.focus();
    input.current?.select();
    onFocused?.();
  }, [focusRequest, onFocused]);
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      onEnterList();
    } else if (event.key === 'Escape' && query) {
      event.preventDefault();
      event.stopPropagation();
      onQuery('');
    }
  };
  return (
    <div className="chat-list-bar">
      {viewChoice}
      <div className="chat-list-bar__field" data-filtered={filter && ''}>
        {/* The magnifier's place also says the list is refreshing. */}
        <span className="chat-list-bar__lead">
          <SearchGlyph />
          <ListRefreshStatus
            compact
            activity="Refreshing chats…"
            phase={refresh?.phase}
            updating={updating}
          />
        </span>
        <input
          ref={input}
          type="search"
          aria-label="Search chats"
          placeholder={filter || viewChoice ? 'Search' : 'Search chats'}
          value={query}
          onChange={(event) => onQuery(event.target.value)}
          onKeyDown={onKeyDown}
        />
        {query ? (
          <button
            type="button"
            className="chat-list-bar__icon"
            aria-label="Clear search"
            onClick={() => onQuery('')}
          >
            <CloseGlyph />
          </button>
        ) : (
          !filter &&
          !sidebarSearch &&
          shortcut &&
          shortcut !== 'Not set' && (
            <span className="chat-list-bar__shortcut" aria-hidden="true">
              <Keycap>{shortcut}</Keycap>
            </span>
          )
        )}
        <span className="chat-list-bar__filter">
          <ActionOverflowMenu
            label={filter ? `Filter chats: ${filter}` : 'Filter chats'}
            menuLabel="Filter chats"
            actions={actions}
            triggerClassName={
              filter ? 'chat-list-bar__scope' : 'chat-list-bar__icon'
            }
            triggerText={filter}
            triggerGlyph={filter ? '' : <FilterGlyph />}
          />
          {filter && (
            <button
              type="button"
              className="chat-list-bar__scope-clear"
              aria-label="Show all chats"
              title="Show all chats"
              onClick={() => clearChatListFilters(scope, status)}
            >
              <CloseGlyph />
            </button>
          )}
        </span>
      </div>
      {onNewChat && (
        <NewChatAction
          variant="secondary"
          shortLabel="New"
          title="New chat"
          className="chat-list-bar__new"
          onClick={(event) => onNewChat(event.currentTarget)}
        />
      )}
    </div>
  );
}
