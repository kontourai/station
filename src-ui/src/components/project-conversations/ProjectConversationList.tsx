import { PROJECT_ROOM_DEFAULT_CHANNEL_NAME } from '@kontourai/station-contracts/project-room';
import type { ApiRequestScope } from '@kontourai/station-sdk/project-rooms';
import { type KeyboardEvent, useRef, useState } from 'react';
import { useIsMobile } from '../../hooks/useIsMobile';
import { isProjectShared } from '../../lib/project-sharing';
import { useRoomCoordinatorEnabled } from '../../views/project-page/ProjectRoomCoordinator';
import { Button } from '../Button';
import { PlusGlyph } from '../icons/Glyph';
import { Empty, ErrorState, SkeletonList } from '../state';
import {
  type ConversationEntry,
  type ConversationUnread,
  TASK_ROOMS_SHOWN,
} from './projectConversationIndex';
import {
  type MemberConversationIndexSource,
  useProjectConversationIndex,
} from './useProjectConversationIndex';
import './ProjectConversationList.css';

/**
 * Which conversation the app is showing: a channel (`null` is the Project's
 * default channel) or a Task room. Absent when neither is on screen.
 */
export type CurrentConversation =
  | { kind: 'channel'; channelId: string | null }
  | { kind: 'task'; taskId: string };

export interface ProjectConversationListProps {
  project: {
    slug: string;
    id: string;
    name: string;
    kind?: unknown;
    sharingEnabled?: boolean;
  };
  requestScope: ApiRequestScope | undefined;
  /** Reads run only while the list is shown. */
  enabled?: boolean;
  /** `sidebar`: compact rows under a Project. `page`: the phone's list. */
  variant: 'sidebar' | 'page';
  current?: CurrentConversation;
  /** `undefined` opens the default channel. */
  onOpenChannel(channelId: string | undefined): void;
  onOpenTask?(taskId: string): void;
  onMoreTasks?(): void;
  onNewChannel?(): void;
  member?: MemberConversationIndexSource;
}

const noTaskOpen = () => {};

interface Row {
  key: string;
  label: string;
  name: string;
  kind: 'channel' | 'task';
  unread?: ConversationUnread;
  working?: boolean;
  current: boolean;
  open(): void;
}

/** What a screen reader hears after the row's visible name. */
function suffix(row: Row) {
  const unread = !row.unread?.unread
    ? ''
    : row.unread.count
      ? `, ${countText(row.unread.count)} unread`
      : ', unread';
  return `${row.kind === 'task' ? ', Task room' : ''}${row.working ? ', agent working' : ''}${unread}${row.unread?.unread && row.unread.mentioned ? ', mentions you' : ''}`;
}

/** The server caps room counts at 99, meaning "99 or more". */
function countText(count: number) {
  return count >= 99 ? '99+' : String(count);
}

/**
 * A Project's channels and Task rooms (#4794, #4795). The sidebar renders it
 * under the expanded Project; a phone renders it as the Project's page.
 * Rows share one tab stop; Up/Down, Home and End move within the list and
 * Enter or Space opens a row.
 */
export function ProjectConversationList({
  project,
  requestScope,
  enabled = true,
  variant,
  current,
  onOpenChannel,
  onOpenTask = noTaskOpen,
  onMoreTasks,
  onNewChannel,
  member,
}: ProjectConversationListProps) {
  const index = useProjectConversationIndex(
    project,
    requestScope,
    enabled,
    member,
  );
  const touch = useIsMobile();
  const coordinator = useRoomCoordinatorEnabled(true);
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const [focusKey, setFocusKey] = useState<string>();

  const channelRows: Row[] = index.channels.entries.map((entry) =>
    rowFor(entry, current, onOpenChannel, onOpenTask),
  );
  const placeholder =
    (isProjectShared(project) || coordinator) &&
    !index.channels.isPending &&
    !index.channels.isError &&
    !index.channels.projectMissing &&
    channelRows.length === 0;
  if (placeholder)
    channelRows.push({
      key: 'channel:default',
      label: PROJECT_ROOM_DEFAULT_CHANNEL_NAME,
      name: PROJECT_ROOM_DEFAULT_CHANNEL_NAME,
      kind: 'channel',
      current: current?.kind === 'channel' && current.channelId === null,
      open: () => onOpenChannel(undefined),
    });
  const taskRows = (variant === 'page' ? index.tasks.entries : [])
    .slice(0, TASK_ROOMS_SHOWN)
    .map((entry) => rowFor(entry, current, onOpenChannel, onOpenTask));
  const moreTasks =
    variant === 'page' && index.tasks.entries.length > TASK_ROOMS_SHOWN;
  const rows = [...channelRows, ...taskRows];
  const moreKey = 'more-tasks';
  const order = [
    ...rows.map((row) => row.key),
    ...(moreTasks ? [moreKey] : []),
  ];
  const stop =
    (focusKey && order.includes(focusKey) && focusKey) ||
    rows.find((row) => row.current)?.key ||
    order[0];

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const at = order.indexOf(
      (event.target as HTMLElement).dataset.conversationRow ?? '',
    );
    if (at < 0) return;
    const next =
      event.key === 'ArrowDown'
        ? Math.min(at + 1, order.length - 1)
        : event.key === 'ArrowUp'
          ? Math.max(at - 1, 0)
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? order.length - 1
              : -1;
    if (next < 0) return;
    event.preventDefault();
    const key = order[next]!;
    setFocusKey(key);
    buttons.current.get(key)?.focus();
  };

  const renderRow = (row: Row) => (
    <li key={row.key} className="conversation-list__item">
      <button
        type="button"
        ref={(node) => {
          if (node) buttons.current.set(row.key, node);
          else buttons.current.delete(row.key);
        }}
        data-conversation-row={row.key}
        tabIndex={row.key === stop ? 0 : -1}
        className={`conversation-list__row${row.unread?.unread ? ' conversation-list__row--unread' : ''}${row.current ? ' conversation-list__row--current' : ''}`}
        aria-current={row.current ? 'page' : undefined}
        // The name names the row; the mark, count and chevron are drawn by
        // CSS, so the visible text is exactly the name's start (label in
        // name, WCAG 2.5.3) and the name stays one exact phrase.
        aria-label={`${row.name}${suffix(row)}`}
        onFocus={() => setFocusKey(row.key)}
        onClick={row.open}
      >
        <span
          className={`conversation-list__mark ${row.kind === 'channel' ? 'conversation-list__hash' : `conversation-list__task-mark${row.working ? ' conversation-list__task-mark--working' : ''}`}`}
          aria-hidden="true"
        />
        <span className="conversation-list__label" title={row.label}>
          {row.label}
        </span>
        {row.kind === 'channel' && row.working ? (
          <span className="conversation-list__working" aria-hidden="true" />
        ) : null}
        {row.unread?.unread && row.unread.mentioned ? (
          <span className="conversation-list__mention" aria-hidden="true" />
        ) : null}
        {row.unread?.unread && row.unread.count ? (
          <span
            className="conversation-list__count"
            data-count={countText(row.unread.count)}
            aria-hidden="true"
          />
        ) : null}
        {variant === 'page' && (
          <span className="conversation-list__chevron" aria-hidden="true" />
        )}
      </button>
    </li>
  );

  if (variant === 'sidebar' && !channelRows.length && !index.channels.isError)
    return null;
  // A page section is a real heading; inside the sidebar's navigation the
  // labels name their groups without adding to the page outline.
  const Heading = variant === 'page' ? 'h2' : 'span';
  // The sidebar is narrow: its failures are the bare glyph row, as the
  // sidebar's other lists say theirs, so the label keeps its words whole.
  const failureMark = variant === 'sidebar' ? 'glyph' : undefined;
  const headingId = (section: string) =>
    `conversation-list-${variant}-${project.slug}-${section}`;
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: arrow keys move between the rows' own buttons; the container only routes them.
    <div
      className={`conversation-list conversation-list--${variant}${touch ? ' conversation-list--touch' : ''}`}
      onKeyDown={onKeyDown}
    >
      <div className="conversation-list__section">
        <div className="conversation-list__heading">
          <Heading id={headingId('channels')}>Channels</Heading>
          {onNewChannel && (
            <button
              type="button"
              className="conversation-list__add"
              aria-label={`New channel in ${project.name}`}
              title="New channel"
              onClick={onNewChannel}
            >
              <PlusGlyph />
            </button>
          )}
        </div>
        {/* One row at a row's height: every Project has its default
            channel, so the list keeps its place when the rows arrive. */}
        {index.channels.isPending ? (
          <SkeletonList count={1} compact label="Loading channels" />
        ) : index.channels.projectMissing ? (
          <Empty
            variant="compact"
            label="This Project isn't on this Station."
          />
        ) : index.channels.isError ? (
          <ErrorState
            variant="compact"
            mark={failureMark}
            title="Couldn't load channels"
            onRetry={index.channels.retry}
          />
        ) : (
          <>
            {channelRows.length > 0 ? (
              <ul
                className="conversation-list__rows"
                aria-labelledby={headingId('channels')}
              >
                {channelRows.map(renderRow)}
              </ul>
            ) : null}
            {index.channels.unreadError && (
              <ErrorState
                variant="compact"
                mark={failureMark}
                title="Couldn't load unread state"
                action={
                  <Button
                    variant="ghost"
                    tone="link"
                    size="sm"
                    aria-label="Retry unread state"
                    onClick={index.channels.retryUnread}
                  >
                    Retry
                  </Button>
                }
              />
            )}
          </>
        )}
      </div>
      {variant === 'page' && (
        <div className="conversation-list__section">
          <div className="conversation-list__heading">
            <Heading id={headingId('tasks')}>Tasks</Heading>
          </div>
          {index.tasks.isPending ? (
            <SkeletonList count={1} compact label="Loading Task rooms" />
          ) : index.tasks.isError ? (
            <ErrorState
              variant="compact"
              mark={failureMark}
              title="Couldn't load task rooms"
              onRetry={index.tasks.retry}
            />
          ) : taskRows.length === 0 ? (
            <Empty
              variant="compact"
              label="A Task's room shows here once it is open."
            />
          ) : (
            <ul
              className="conversation-list__rows"
              aria-labelledby={headingId('tasks')}
            >
              {taskRows.map(renderRow)}
              {moreTasks && (
                <li className="conversation-list__item">
                  <button
                    type="button"
                    ref={(node) => {
                      if (node) buttons.current.set(moreKey, node);
                      else buttons.current.delete(moreKey);
                    }}
                    data-conversation-row={moreKey}
                    tabIndex={moreKey === stop ? 0 : -1}
                    className="conversation-list__row conversation-list__more"
                    onFocus={() => setFocusKey(moreKey)}
                    onClick={onMoreTasks}
                  >
                    <span className="conversation-list__label">More Tasks</span>
                    {variant === 'page' && (
                      <span
                        className="conversation-list__chevron"
                        aria-hidden="true"
                      >
                        ›
                      </span>
                    )}
                  </button>
                </li>
              )}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

function rowFor(
  entry: ConversationEntry,
  current: CurrentConversation | undefined,
  onOpenChannel: (channelId: string | undefined) => void,
  onOpenTask: (taskId: string) => void,
): Row {
  if (entry.kind === 'channel') {
    const { channel } = entry;
    return {
      key: entry.key,
      label: channel.name,
      name: channel.name,
      kind: 'channel',
      unread: entry.unread,
      working: entry.working,
      current:
        current?.kind === 'channel' &&
        (current.channelId === null
          ? channel.isDefault
          : current.channelId === channel.channelId),
      // The default channel is addressed without an id, as the room is.
      open: () =>
        onOpenChannel(channel.isDefault ? undefined : channel.channelId),
    };
  }
  return {
    key: entry.key,
    label: entry.task.title,
    name: entry.task.title,
    kind: 'task',
    unread: entry.unread,
    working: entry.working,
    current: current?.kind === 'task' && current.taskId === entry.task.id,
    open: () => onOpenTask(entry.task.id),
  };
}
