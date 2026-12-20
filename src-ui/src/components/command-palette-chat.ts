import {
  isNotificationStationId,
  NOTIFICATION_STATION_QUERY_PARAM,
  notificationSessionHref,
} from '@kontourai/station-contracts/notification';
import { useSyncExternalStore } from 'react';
import { activeChatsStore } from '../contexts/active-chats-store';
import { navigationStore } from '../contexts/navigation-store';
import {
  isChatInForeground,
  subscribeForegroundChat,
} from '../hooks/orchestration/chatForeground';

interface PermissionCommand {
  chatId: string;
  modeLabel: string;
  open: () => void;
}

const permissions = new Set<PermissionCommand>();
const listeners = new Set<() => void>();
const notify = () => {
  for (const listener of listeners) listener();
};

export function registerChatPermissionCommand(command: PermissionCommand) {
  permissions.add(command);
  notify();
  return () => {
    permissions.delete(command);
    notify();
  };
}

function activePermissionCommand() {
  const chats = activeChatsStore.getSnapshot();
  const matches = [...permissions].filter(({ chatId }) => {
    const chat = chats[chatId];
    return isChatInForeground({
      chatKey: chatId,
      threadId: chat?.currentSessionId ?? chatId,
      conversationId: chat?.conversationId,
    });
  });
  return matches.length === 1 ? matches[0] : undefined;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  const unsubscribe = subscribeForegroundChat(listener);
  return () => {
    listeners.delete(listener);
    unsubscribe();
  };
}

const absent = () => undefined;

export function useChatPermissionCommand(enabled: boolean) {
  return useSyncExternalStore(
    enabled ? subscribe : absentSubscription,
    enabled ? activePermissionCommand : absent,
    absent,
  );
}

const absentSubscription = () => () => {};

export function openChatPermissionCommand(command: PermissionCommand) {
  if (activePermissionCommand() === command) command.open();
}

export function commandPaletteLink(apiBase: string): string {
  const { activeChat, activeConversation } = navigationStore.getSnapshot();
  const selected = activeChat ?? activeConversation;
  const chats = activeChatsStore.getSnapshot();
  const aliases =
    selected && !chats[selected]
      ? Object.values(chats).filter(
          (chat) =>
            chat.conversationId === selected ||
            chat.currentSessionId === selected,
        )
      : [];
  const chat =
    selected && isChatInForeground({ threadId: selected })
      ? (chats[selected] ?? (aliases.length === 1 ? aliases[0] : undefined))
      : undefined;
  const current = new URL(window.location.href);
  const base = /^https?:$/.test(current.protocol)
    ? current
    : new URL(apiBase || current, current);
  const sessionId = chat?.conversationId ?? chat?.currentSessionId;
  const url = sessionId
    ? new URL(
        notificationSessionHref({ sessionId, projectSlug: chat?.projectSlug }),
        base,
      )
    : new URL(current.pathname + current.search + current.hash, base);
  const stationId =
    chat?.stationBinding?.environmentId ?? chat?.peerChat?.environmentId;
  if (sessionId && isNotificationStationId(stationId)) {
    url.searchParams.set(NOTIFICATION_STATION_QUERY_PARAM, stationId);
  }
  return url.href;
}
