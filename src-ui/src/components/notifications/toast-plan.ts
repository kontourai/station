import type { FeatureSettings } from '@kontourai/station-contracts/device-settings';
import type { AgentNotificationLevel } from '@kontourai/station-contracts/notification-preferences';
import { readNotificationEnvelope } from '@kontourai/station-shared/notification-envelope';
import { activeChatsStore } from '../../contexts/active-chats-store';
import type { useNotificationHistory } from '../../contexts/ToastContext';
import { notificationOpenTarget } from '../../lib/notificationStationOpen';
import { selectToastStackItems } from './toast-stack-layout';

export type Notice = ReturnType<typeof useNotificationHistory>[number];
export interface ToastPreferences {
  mode: NonNullable<FeatureSettings['toastMode']>;
  projects: readonly { slug: string; id: string; name: string }[];
  perProject: Record<string, AgentNotificationLevel>;
  perAgent?: Record<string, AgentNotificationLevel>;
  agentNotifications?: AgentNotificationLevel;
  loading?: boolean;
}

function describe(item: Notice, preferences: ToastPreferences) {
  const envelope = readNotificationEnvelope({ metadata: item.metadata });
  const source = envelope?.source;
  const projectId =
    source && 'projectId' in source ? source.projectId : undefined;
  const slug =
    !projectId && item.sessionId
      ? activeChatsStore.getChatForExecutionSession(item.sessionId)?.projectSlug
      : undefined;
  const project = preferences.projects.find((candidate) =>
    projectId ? candidate.id === projectId : candidate.slug === slug,
  );
  const projectLevel = preferences.perProject[projectId ?? project?.id ?? ''];
  const level =
    source?.kind === 'agent'
      ? (preferences.perAgent?.[source.agent ?? ''] ??
        projectLevel ??
        preferences.agentNotifications)
      : projectLevel;
  const important = Boolean(
    item.dedupeKey === 'settings-alert-preview' ||
      item.actionError ||
      item.pendingAction !== undefined ||
      item.needsAttention ||
      item.type === 'error' ||
      item.type === 'warning' ||
      envelope?.urgency === 'failed' ||
      envelope?.urgency === 'attention' ||
      item.actions?.some(
        (action) =>
          !action.opensDestination && action.onClick !== item.onNavigate,
      ) ||
      item.metadata?.surface === 'connections:pairing',
  );
  // News of an agent or the Station is in the Inbox too. Everything else
  // answers what the person just did, and nothing repeats it: a failure of
  // that is said however quiet the alerts are.
  const news =
    item.type === 'turn-activity' ||
    item.type === 'tool-activity' ||
    Boolean(item.metadata && !('detail' in item.metadata));
  return {
    project,
    important,
    muted:
      (news && (level === 'off' || preferences.mode === 'quiet')) ||
      (!important &&
        (level === 'off' ||
          level === 'attention-only' ||
          preferences.mode !== 'all')),
  };
}

// Once a burst folds, freeing a slot must never replay the older cards.
export function planToasts(
  items: Notice[],
  phone: boolean,
  preferences?: ToastPreferences,
) {
  const group: Notice[] = [];
  const quiet: Notice[] = [];
  const compact: Notice[] = [];
  const projects = new Map<string, string>();
  if (!preferences)
    return {
      cards: selectToastStackItems(items, phone),
      group,
      quiet,
      compact,
      projects,
      importantCount: 0,
    };
  const priority: Notice[] = [];
  const routine: Notice[] = [];
  // Chats that failed stand above those that finished.
  const turns: Notice[] = [];
  const undo: Notice[] = [];
  let importantCount = 0;
  for (const item of items) {
    if (item.undo && !item.actionError) {
      if (item.presentation === 'compact' || undo.length) compact.push(item);
      else undo.push(item);
      continue;
    }
    const { important, project, muted } = describe(item, preferences);
    if (project) projects.set(item.id, project.name);
    if (item.pendingAction !== undefined || item.actionError)
      priority.unshift(item);
    else if (muted) quiet.push(item);
    else if (preferences.loading && (item.sessionId || item.metadata?.envelope))
      continue;
    else if (item.presentation === 'grouped') {
      group.push(item);
      if (important) importantCount++;
    } else if (item.turns) {
      if (item.needsAttention) turns.unshift(item);
      else turns.push(item);
    } else if (important) priority.push(item);
    else routine.push(item);
  }
  const cards = selectToastStackItems([...undo, ...priority], phone);
  const overflow = priority.slice(cards.length - undo.length);
  importantCount += overflow.length;
  group.unshift(...overflow);
  // One that finds no room waits, and its time does not run: on a phone the
  // second would lie over the page instead of the top bar.
  cards.push(
    ...selectToastStackItems([...cards, ...turns], phone).slice(cards.length),
  );
  if (
    group.length ||
    selectToastStackItems([...cards, ...routine], phone).length <
      cards.length + routine.length
  ) {
    group.push(...routine);
  } else cards.push(...routine);
  return { cards, group, quiet, compact, projects, importantCount };
}

export function toastTarget(item: Notice) {
  const metadata = item.metadata;
  if (!metadata || metadata.envelope) return;
  const nav = metadata.navigateTo;
  if (nav && typeof nav === 'object') {
    if ('project' in nav && typeof nav.project === 'string' && nav.project)
      return nav;
    if ('mode' in nav && nav.mode === 'pair-device') return nav;
    if ('path' in nav && notificationOpenTarget(nav.path)) return nav;
  }
  if (notificationOpenTarget(metadata.link)) return { path: metadata.link };
}
