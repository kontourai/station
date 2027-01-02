import type { EngineId } from '@kontourai/station-contracts/agent-identity';
import { engineDisplayLabel } from '@kontourai/station-contracts/engine-display';
import {
  MODEL_PROVIDER_AMBIGUOUS_CLAUSE,
  MODEL_PROVIDER_AMBIGUOUS_CODE,
} from '@kontourai/station-contracts/model-provider-ambiguous';
import { INBOX_PATH } from '@kontourai/station-contracts/surface-deep-link';
import { showChatPageOrDock } from '../../app-shell/chat-placement';
import { openBellPanel } from '../../components/notifications/bell-panel';
import {
  type StationStateScope,
  stationStateKey,
} from '../../connections/station-state';
import { activeChatsStore } from '../../contexts/active-chats-store';
import { navigationStore } from '../../contexts/NavigationContext';
import { stripAnsi, toastStore } from '../../contexts/ToastContext';
import { deriveSessionTitle } from '../../utils/derive-session-title';
import {
  isChatSnoozed,
  subscribeSnoozedChats,
} from '../../utils/snoozed-chats';
import { isChatInForeground, subscribeForegroundChat } from './chatForeground';
import { isReplayThread } from './replay/replay-registry';

/**
 * End-of-turn toasts for chats the user is not looking at.
 *
 * A turn ending is the moment a chat needs its user again, so a chat in the
 * background says so once per turn: it finished, it failed, it stopped for a
 * reason other than this user's Stop, or the engine replied on its own
 * (#2324). The foreground chat never toasts; the transcript already shows it,
 * and a toast goes away once its chat comes to the foreground.
 *
 * The server also records the same news (`turn-completion-notifications.ts`)
 * and its delivery router decides which surfaces it interrupts: a focused
 * surface with a live stream gets no OS alert or push for it. This client
 * does not toast those records (`handleNotificationDeliveredToast`), so in
 * the app this module is the one place a turn ending is toasted.
 *
 * Needs-input is not handled here: `request.opened` already raises an
 * approval card for every request, foreground or not.
 */

/**
 * How long a stop-like terminal waits for the `session.stop-settled` fact
 * that says a user asked for it. An engine's cooperative cancel publishes its
 * own `turn.aborted` BEFORE Station publishes the settled stop, so a Stop
 * made on another device reaches this client abort-first.
 */
export const STOP_FACT_GRACE_MS = 1500;

const SNIPPET_MAX = 100;
const REASON_MAX = 80;
const HANDLED_LIMIT = 500;

type TerminalKind = 'completed' | 'aborted' | 'error';

export type TurnAttentionOutcome =
  | 'finished'
  | 'replied'
  | 'failed'
  | 'reply-failed'
  | 'stopped';

const handledTurns = new Set<string>();
const userStoppedTurns = new Set<string>();
const stallStoppedTurns = new Set<string>();
const pendingTurns = new Map<string, ReturnType<typeof setTimeout>>();

/**
 * #4396: `handledTurns` lived only in this page's memory, so every reload
 * replayed recent terminal events into it empty and toasted each of them
 * again, labelled "just now". The turns this device already settled are kept
 * here, bounded like `handledTurns`, and read ONCE when the page loads: a
 * turn settled before this load is not news to it. Live tabs keep their own
 * in-memory record, so two open tabs still each hear about a new turn.
 */
export const SETTLED_TURNS_STORAGE_KEY = 'station.turnAttention.settled';

function readSettledTurns(): Set<string> {
  try {
    const raw = globalThis.localStorage?.getItem(SETTLED_TURNS_STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return new Set(
      Array.isArray(parsed)
        ? parsed.filter((key): key is string => typeof key === 'string')
        : [],
    );
  } catch {
    return new Set();
  }
}

function persistSettledTurn(key: string): void {
  try {
    const storage = globalThis.localStorage;
    if (!storage) return;
    const settled = readSettledTurns();
    settled.delete(key);
    remember(settled, key);
    storage.setItem(SETTLED_TURNS_STORAGE_KEY, JSON.stringify([...settled]));
  } catch {
    // Storage full or refused: this page still dedupes in memory.
  }
}

let settledBeforeLoad: Set<string> | undefined;

function settledBeforeThisLoad(key: string): boolean {
  settledBeforeLoad ??= readSettledTurns();
  return settledBeforeLoad.has(key);
}

function turnKey(
  threadId: string,
  turnId: string,
  station?: StationStateScope,
): string {
  return station && station.binding.affinity.kind !== 'host'
    ? JSON.stringify([stationStateKey(station.binding), threadId, turnId])
    : `${threadId}\u0000${turnId}`;
}

function remember(set: Set<string>, key: string): void {
  set.add(key);
  if (set.size > HANDLED_LIMIT) {
    const oldest = set.values().next().value;
    if (oldest !== undefined) set.delete(oldest);
  }
}

function settle(key: string): void {
  remember(handledTurns, key);
  persistSettledTurn(key);
  const pending = pendingTurns.get(key);
  if (pending) {
    clearTimeout(pending);
    pendingTurns.delete(key);
  }
}

/**
 * Test seam: forget every turn this module has seen. `reload` simulates a
 * page load instead: this page's memory is lost, but what it persisted is
 * read afresh.
 */
export function resetTurnAttentionNotifications(
  options: { reload?: boolean } = {},
): void {
  for (const timer of pendingTurns.values()) clearTimeout(timer);
  pendingTurns.clear();
  handledTurns.clear();
  userStoppedTurns.clear();
  stallStoppedTurns.clear();
  unread.clear();
  stopWatching?.();
  stopWatching = undefined;
  settledBeforeLoad = undefined;
  if (options.reload) return;
  try {
    globalThis.localStorage?.removeItem(SETTLED_TURNS_STORAGE_KEY);
  } catch {
    // Nothing persisted to forget.
  }
}

/**
 * First ~100 characters of an answer as plain text: markdown syntax,
 * code fences and ANSI escapes removed, whitespace collapsed.
 */
function plainTextSnippet(
  text: string | undefined,
  max = SNIPPET_MAX,
): string | undefined {
  if (!text) return undefined;
  const plain = stripAnsi(text)
    .replace(/```[^\n]*\n?/g, ' ')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+[.)])\s+/gm, '')
    .replace(/[`*_~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!plain) return undefined;
  return plain.length > max ? `${plain.slice(0, max - 1).trimEnd()}…` : plain;
}

function agentLabel(
  chat: { agentName?: string; agentSlug?: string } | undefined,
  provider: EngineId,
): string {
  const engine = engineDisplayLabel(provider) ?? provider;
  const agent = chat?.agentName || chat?.agentSlug;
  if (!agent || agent.toLowerCase() === engine.toLowerCase()) return engine;
  return `${agent} (${engine})`;
}

/** The toast's one-line outcome, in plain words. */
function describeTurnOutcome(
  who: string,
  outcome: TurnAttentionOutcome,
): string {
  switch (outcome) {
    case 'finished':
      return `${who} finished`;
    case 'replied':
      return `${who} replied on its own`;
    case 'failed':
      return `${who} failed`;
    case 'reply-failed':
      return `${who}'s reply failed`;
    case 'stopped':
      return `${who} stopped`;
  }
}

export type TurnTerminal = {
  station?: StationStateScope;
  threadId: string;
  turnId: string | undefined;
  provider: EngineId;
  kind: TerminalKind;
  /** `turn.completed` with `finishReason: 'cancelled'` — a stop, if one was asked for. */
  cancelled?: boolean;
  providerTurn: boolean;
  /** A provider turn the engine closed without a result of its own. */
  closedWithoutResult?: boolean;
  /** The answer text, for a completed turn. */
  text?: string;
  /** Why it failed or stopped. */
  reason?: string;
  failureCode?: typeof MODEL_PROVIDER_AMBIGUOUS_CODE;
};

function outcomeFor(
  terminal: TurnTerminal,
  key: string,
): TurnAttentionOutcome | undefined {
  if (terminal.kind === 'completed') {
    if (terminal.providerTurn) {
      return terminal.closedWithoutResult ? undefined : 'replied';
    }
    return 'finished';
  }
  if (terminal.kind === 'aborted') {
    if (terminal.providerTurn) return 'reply-failed';
    // Only a settled stop says something stopped the turn. An abort nothing
    // asked for is the engine failing, as the server's push reads it.
    return stallStoppedTurns.has(key) ? 'stopped' : 'failed';
  }
  return terminal.providerTurn ? 'reply-failed' : 'failed';
}

function isOwnStop(key: string, turnId: string, chatKey?: string): boolean {
  if (userStoppedTurns.has(key)) return true;
  const chat = chatKey ? activeChatsStore.getSnapshot()[chatKey] : undefined;
  return chat?.stopPending === true || chat?.stopSettledTurnId === turnId;
}

/** The chats a notice still speaks for, by the thread that ended. */
type UnreadChat = {
  chatKey: string;
  threadId: string;
  snoozeIds?: readonly (string | undefined)[];
};
const unread = new Map<string, UnreadChat>();
let stopWatching: (() => void) | undefined;

function onScreen({ chatKey, threadId }: UnreadChat) {
  return isChatInForeground({
    chatKey,
    threadId,
    conversationId: activeChatsStore.getSnapshot()[chatKey]?.conversationId,
  });
}

/** Opening a chat clears any notice. Snoozing it clears only host answers. */
function dismissRead(): void {
  toastStore.settleTurns((threadId) => {
    const chat = unread.get(threadId);
    if (!chat) return false;
    const snoozed = chat.snoozeIds && isChatSnoozed(chat.snoozeIds);
    if (!snoozed && !onScreen(chat)) return false;
    unread.delete(threadId);
    return true;
  });
  if (toastStore.hasTurns()) return;
  unread.clear();
  stopWatching?.();
  stopWatching = undefined;
}

function dismissOnceRead(chat: UnreadChat): void {
  unread.set(chat.threadId, chat);
  if (stopWatching) return;
  const stopChats = subscribeForegroundChat(dismissRead);
  const stopSnoozes = subscribeSnoozedChats(dismissRead);
  globalThis.document?.addEventListener('visibilitychange', dismissRead);
  stopWatching = () => {
    stopChats();
    stopSnoozes();
    globalThis.document?.removeEventListener('visibilitychange', dismissRead);
  };
}

function show(terminal: TurnTerminal & { turnId: string }): void {
  const station = terminal.station;
  if (station && !station.isCurrent()) return;
  const key = turnKey(terminal.threadId, terminal.turnId, station);
  settle(key);
  const outcome = outcomeFor(terminal, key);
  if (!outcome) return;
  const chatKey =
    activeChatsStore.getChatKeyForExecutionSession(
      terminal.threadId,
      station,
    ) ?? terminal.threadId;
  const chat = activeChatsStore.getSnapshot()[chatKey];
  if (onScreen({ chatKey, threadId: terminal.threadId })) return;
  const answered = outcome === 'finished' || outcome === 'replied';
  // Snoozed on the host: the answer waits in the chat list and the Inbox.
  const snoozeIds =
    answered && (!station || station.binding.affinity.kind === 'host')
      ? [chat?.conversationId, terminal.threadId]
      : undefined;
  if (snoozeIds && isChatSnoozed(snoozeIds)) return;
  const who = agentLabel(chat, terminal.provider);
  const navigateTo = chat?.conversationId ?? chatKey;
  const open = () => {
    navigationStore.setActiveChat(navigateTo);
    showChatPageOrDock(() => navigationStore.setDockState(true));
  };
  toastStore.showTurnActivity({
    openAll: () => {
      if (!openBellPanel()) navigationStore.navigate(INBOX_PATH);
    },
    sessionId: terminal.threadId,
    message:
      terminal.failureCode === MODEL_PROVIDER_AMBIGUOUS_CODE
        ? `${who} couldn’t start: ${MODEL_PROVIDER_AMBIGUOUS_CLAUSE}`
        : describeTurnOutcome(who, outcome),
    ...(terminal.failureCode === MODEL_PROVIDER_AMBIGUOUS_CODE
      ? {
          metadata: {
            failureCode: terminal.failureCode,
            environmentId:
              station?.binding.environmentId ??
              chat?.stationBinding?.environmentId ??
              null,
          },
        }
      : {}),
    chatKey,
    // The chat list's own rule. The chat's messages may name it here: the
    // notice has no server title to fall back to, as the list and header do.
    conversationTitle: deriveSessionTitle(
      { title: chat?.title ?? '' },
      undefined,
      chat?.messages ?? [],
    ),
    // What it answered, or why it did not. The refusal has a way out of its own.
    detail: answered
      ? plainTextSnippet(terminal.text)
      : terminal.failureCode === MODEL_PROVIDER_AMBIGUOUS_CODE
        ? undefined
        : plainTextSnippet(terminal.reason, REASON_MAX),
    failed: !answered,
    onNavigate: open,
  });
  dismissOnceRead({ chatKey, threadId: terminal.threadId, snoozeIds });
}

/**
 * Called by each terminal handler (`turn.completed`, `turn.aborted`, a
 * turn-ending `runtime.error`) once the event has been applied to the chat.
 */
export function notifyTurnTerminal(terminal: TurnTerminal): void {
  const { threadId, turnId } = terminal;
  if (!turnId || isReplayThread(threadId)) return;
  const station = terminal.station;
  if (station && !station.isCurrent()) return;
  const key = turnKey(threadId, turnId, station);
  if (handledTurns.has(key) || pendingTurns.has(key)) return;
  if (settledBeforeThisLoad(key)) {
    remember(handledTurns, key);
    return;
  }
  const chatKey = activeChatsStore.getChatKeyForExecutionSession(
    threadId,
    station,
  );
  if (isOwnStop(key, turnId, chatKey)) {
    settle(key);
    return;
  }
  const stopLike = terminal.kind !== 'completed' || terminal.cancelled === true;
  if (!stopLike) {
    show({ ...terminal, turnId });
    return;
  }
  // Wait for the settled-stop fact; a user's Stop suppresses this in
  // `observeStopSettled`. An unaccompanied cancelled completion keeps its
  // ordinary finished/replied reading, as the server's push does.
  pendingTurns.set(
    key,
    setTimeout(() => {
      pendingTurns.delete(key);
      if (isOwnStop(key, turnId, chatKey)) {
        settle(key);
        return;
      }
      show({ ...terminal, turnId });
    }, STOP_FACT_GRACE_MS),
  );
}

/**
 * `session.stop-settled`: a user's Stop (`initiatedBy` absent on events that
 * predate the field, when only users could stop) is this user's own act, not
 * news. A stall-watchdog stop is not, and still toasts.
 */
export function observeStopSettled(
  event: {
    threadId: string;
    turnId?: string;
    initiatedBy?: 'user' | 'stall';
  },
  station?: StationStateScope,
): void {
  if (!event.turnId) return;
  const key = turnKey(event.threadId, event.turnId, station);
  if (event.initiatedBy === 'stall') {
    remember(stallStoppedTurns, key);
    return;
  }
  remember(userStoppedTurns, key);
  if (pendingTurns.has(key)) settle(key);
}
