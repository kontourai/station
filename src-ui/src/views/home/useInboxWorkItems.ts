import type {
  OrchestrationSessionSummary,
  TaskListRecord,
} from '@kontourai/station-sdk';
import { useMemo } from 'react';
import { useOpenChatInbox } from '../../contexts/open-chats-store';
import { useProjectNames } from '../../hooks/useProjectNames';
import type { AgentSummary } from '../../types';
import { useHomeTaskStatus } from './home-task-status-loader';
import {
  buildHomeWorkItems,
  type HomeWorkItem,
  type RemoteHomeEnvironmentSessions,
  type ResolveModelLabel,
  withProjectNames,
} from './home-view-model';

/**
 * THE inbox's items: every chat open in this tab merged with the server
 * session it correlates with, plus every other local session, by the one
 * derivation Home's work list also runs (`buildHomeWorkItems`).
 *
 * The dock inbox, the mobile task switcher and the sidebar's Open-chats
 * mini-inbox all read their rows from here. Before this hook the sidebar
 * built its rows from `useOpenChats` alone, which labels a chat from the
 * chat store and borrows only Running/Failed/Draft from the session; a
 * session awaiting an approval therefore read "Needs approval" in the dock
 * and "Idle" in the sidebar for the same chat. One item, one ladder
 * (`workStatus`), so two surfaces cannot disagree.
 *
 * Durable Tasks retain their correlated chat as a child row; recorded
 * delegation and Task links are folded by the shared lane presentation.
 */
const NO_TASKS: TaskListRecord[] = [];
const NO_REMOTE: RemoteHomeEnvironmentSessions[] = [];

export function useInboxWorkItems(
  agents: AgentSummary[],
  sessions: OrchestrationSessionSummary[],
  resolveModelLabel?: ResolveModelLabel,
  tasks: TaskListRecord[] = NO_TASKS,
  remoteEnvironments: RemoteHomeEnvironmentSessions[] = NO_REMOTE,
): HomeWorkItem[] {
  const { items: openChatItems, currentSessionIdByConversation } =
    useOpenChatInbox(agents, sessions, resolveModelLabel);
  const projectNames = useProjectNames();
  const { status: taskStatus } = useHomeTaskStatus(tasks);
  return useMemo(
    () =>
      withProjectNames(
        buildHomeWorkItems({
          chats: {},
          sessions,
          tasks,
          taskStatus,
          remoteEnvironments,
          retainTaskChildren: true,
          agents,
          chatItems: openChatItems,
          currentSessionIdByConversation,
          ...(resolveModelLabel ? { resolveModelLabel } : {}),
        }),
        projectNames,
      ),
    [
      agents,
      projectNames,
      tasks,
      taskStatus,
      remoteEnvironments,
      currentSessionIdByConversation,
      openChatItems,
      resolveModelLabel,
      sessions,
    ],
  );
}

/**
 * The inbox items that are chats open in this tab, in inbox order: the
 * sidebar's mini-inbox is this slice of the dock's list, never a list of its
 * own. A merged row keeps its chat's `chatSessionId`, which is the lookup.
 */
export function openChatInboxRows(
  items: readonly HomeWorkItem[],
): HomeWorkItem[] {
  return items.filter((item) => item.chatSessionId !== undefined);
}
