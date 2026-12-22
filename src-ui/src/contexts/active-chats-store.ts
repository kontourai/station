import { currentDeviceNoun } from '@kontourai/station-connect/current-device';
import type { ConversationTurnActivity } from '@kontourai/station-contracts/orchestration';
import type { StationConnection } from '../connections/station-connection';
import {
  chatBelongsToStation,
  conversationStateKey,
  outboundStationIdentity,
  type StationStateScope,
  stationStateKey,
} from '../connections/station-state';
import { migrateSnoozeKeys } from '../utils/activity-snooze-store';
import { newerConversationActivity } from '../utils/conversation-activity';
import { migrateInboxDismissals } from '../utils/inbox-dismissal-store';
import { migrateInboxPins } from '../utils/inbox-pin-store';
import { log } from '../utils/logger';
import { derivePlanArtifactFromStreamingState } from '../utils/planArtifacts';
import {
  type ActiveChatMetadata,
  type ActiveChatsMap,
  type ActiveChatsStoreOptions,
  appendInputHistory,
  assignConversationIdState,
  type BackendTimestampMessage,
  type BackgroundTaskNotice,
  type ChatUIState,
  clearEphemeralMessagesState,
  clearInputState,
  clearQueueState,
  createDefaultChatState,
  createEphemeralMessageState,
  defaultBackendMessages,
  type EphemeralEnd,
  editQueuedMessageState,
  hydrateActiveChats,
  mergeChatUpdates,
  navigateHistoryDownState,
  navigateHistoryUpState,
  QUEUED_MESSAGES_MAX_COUNT,
  removeQueuedMessageState,
  reorderQueuedMessageState,
  serializeActiveChats,
  settleEphemeralMessages,
} from './active-chats-state';

import { backgroundTasksStore } from './background-tasks-store';
import { conversationsStore } from './conversations-store';

export type {
  ActiveChatMetadata,
  ActiveChatsMap,
  ActiveChatsStoreOptions,
  BackendTimestampMessage,
  ChatUIState,
} from './active-chats-state';

// Constructed in unit tests via dynamic import; the app uses the singleton below.
export class ActiveChatsStore {
  private chats: ActiveChatsMap = {};
  private listeners = new Set<() => void>();
  private snapshot = { ...this.chats };
  /** Ephemeral draft occurrence tokens; never persisted or reused after removal. */
  private draftRevisions = new Map<string, object>();
  private readonly storageKey: string;
  /** #6116: the Station (saved connection) whose chats `chats` holds. */
  private stationOwner: string | null = null;
  /** #6116: the chats put away for each other Station, and their unsent text. */
  private readonly stationStashes = new Map<
    string,
    { serialized: string; inputs: Record<string, string> }
  >();
  private readonly storage:
    | (Pick<Storage, 'getItem' | 'setItem'> &
        Partial<Pick<Storage, 'removeItem'>>)
    | null;
  private getBackendMessages: (
    agentSlug: string,
    conversationId: string,
  ) => BackendTimestampMessage[];
  private readonly now: () => number;
  private readonly randomId: () => string;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  /**
   * Which chats have already been told about the CURRENT run of refused
   * writes. 3: this was one store-wide latch, so a
   * write that failed while no chat held a queue consumed it, and every queue
   * created afterwards stayed silent until some write happened to succeed. The
   * notice is per chat, so a chat that acquires a queue during a failure run
   * still gets told.
   */
  private storageFailureReportedFor = new Set<string>();
  /**
   * #2309: the newest server activity record per conversation, including
   * conversations no chat holds yet (a list row, a sessions read). A chat
   * that later names the conversation starts from this record instead of
   * waiting for the next carrier.
   */
  private activityByConversation = new Map<string, ConversationTurnActivity>();

  constructor(options: ActiveChatsStoreOptions = {}) {
    this.storageKey = options.storageKey ?? 'activeChats';
    this.storage =
      options.storage ??
      (typeof window !== 'undefined' ? window.sessionStorage : null);
    this.getBackendMessages =
      options.getBackendMessages ?? defaultBackendMessages;
    this.now = options.now ?? (() => Date.now());
    this.randomId = options.randomId ?? (() => Math.random().toString(36));
    this.loadFromStorage();
    for (const [key, chat] of Object.entries(this.chats)) {
      for (const id of [key, chat.conversationId, chat.currentSessionId])
        if (id) backgroundTasksStore.retainChat(id, chat.stationBinding);
    }
  }

  private loadFromStorage() {
    try {
      const stored = this.storage?.getItem(this.storageKey);
      if (!stored) {
        return;
      }
      const minimal = JSON.parse(stored) as Parameters<
        typeof hydrateActiveChats
      >[0];
      this.chats = hydrateActiveChats(minimal);
      this.snapshot = { ...this.chats };
    } catch (error) {
      log.api('Failed to load active chats from sessionStorage:', error);
    }
  }

  private saveToStorage(): boolean {
    if (!this.storage) return false;
    try {
      const minimal = serializeActiveChats(this.chats);
      this.storage.setItem(this.storageKey, JSON.stringify(minimal));
      // #6116: the owner travels with every list written, so the stored pair
      // always agree, whichever write got through last.
      if (this.stationOwner)
        this.storage.setItem(this.ownerKey(), this.stationOwner);
      // A write got through: the run is over and a later failure is news
      // again, for every chat.
      this.storageFailureReportedFor.clear();
      return true;
    } catch (error) {
      log.api('Failed to save active chats to sessionStorage:', error);
      // review: this used to be console-only. A failed write means
      // the follow-ups this chat is holding will NOT survive a reload, and the
      // one place that matters is the chat holding them — so say it there,
      // once per chat per failure run, rather than leaving the user to
      // believe their text is safe.
      let notified = false;
      for (const [sessionId, chat] of Object.entries(this.chats)) {
        // archive#3706: unsent records are held on the same
        // promise as queued follow-ups — a chat whose queue is empty but
        // whose "Not sent" rows are populated was the exact state a
        // permanent drop creates, and a refused write left those rows
        // LOOKING retained while reload would destroy them.
        if (
          !chat.queuedMessages?.length &&
          !chat.unsentMessages?.length &&
          !chat.skillExperienceDraft &&
          !chat.skillExperienceDraftInvalid
        )
          continue;
        if (this.storageFailureReportedFor.has(sessionId)) continue;
        this.storageFailureReportedFor.add(sessionId);
        this.appendSystemNotice(
          sessionId,
          `${currentDeviceNoun().sentenceStart} refused to save the messages this chat is holding for you, so they will not survive a reload. Copy anything you need to keep.`,
        );
        notified = true;
      }
      if (notified) this.notify(false);
      return false;
    }
  }

  /**
   * #6116: open chats belong to the Station they were opened on: the saved
   * connection active when they were. A host chat carries no Station
   * identity of its own, so without this a chat opened on one Station was
   * listed — title and all — on the next one.
   *
   * Called whenever the active connection changes, verified or not: an
   * unreachable or older Station still renders the dock. Unchanged: nothing
   * happens. The first owner in a tab adopts what it already holds (a reload,
   * or chats saved before owners were recorded). A different owner puts the
   * current chats away under the connection being left, without treating
   * them as closed, and restores what the entering one had open, from the
   * persisted form, so each re-opens against its Station rather than showing
   * a turn as it stood when it was put away. Unsent text comes back too: a
   * host chat's input is not persisted, and a switch never lost it before.
   */
  switchStation(owner: string): void {
    const leaving = this.stationOwner ?? this.readStorage(this.ownerKey());
    this.stationOwner = owner;
    if (leaving === owner) return;
    if (leaving !== null) {
      this.flushPendingSave();
      const inputs: Record<string, string> = {};
      for (const [key, chat] of Object.entries(this.chats))
        if (chat.input) inputs[key] = chat.input;
      const outgoing = JSON.stringify(serializeActiveChats(this.chats));
      // Kept in memory as well, so a refused write loses nothing this tab
      // could still bring back.
      this.stationStashes.set(leaving, { serialized: outgoing, inputs });
      this.writeStorage(this.stationStashKey(leaving), outgoing);
      const kept = this.stationStashes.get(owner);
      this.stationStashes.delete(owner);
      let restored: ActiveChatsMap = {};
      try {
        const stashed =
          kept?.serialized ??
          this.readStorage(this.stationStashKey(owner)) ??
          undefined;
        if (stashed)
          restored = hydrateActiveChats(
            JSON.parse(stashed) as Parameters<typeof hydrateActiveChats>[0],
          );
      } catch (error) {
        log.api('Failed to restore open chats for this Station:', error);
      }
      for (const [key, chat] of Object.entries(restored))
        if (!chat.input && kept?.inputs[key])
          restored[key] = { ...chat, input: kept.inputs[key] };
      this.chats = restored;
      this.draftRevisions.clear();
      this.storageFailureReportedFor.clear();
      for (const [key, chat] of Object.entries(this.chats)) {
        for (const id of [key, chat.conversationId, chat.currentSessionId])
          if (id) backgroundTasksStore.retainChat(id, chat.stationBinding);
      }
      // Written now, not debounced: a reload inside the debounce window
      // would otherwise find the leaving Station's chats under the entering
      // owner. A refused write leaves the stored owner and list as they were,
      // and the entering Station's stash in place, so a reload swaps again
      // instead of adopting.
      if (this.saveToStorage()) {
        try {
          this.storage?.removeItem?.(this.stationStashKey(owner));
        } catch {}
      }
    } else this.writeStorage(this.ownerKey(), owner);
    this.notify();
  }

  private ownerKey(): string {
    return `${this.storageKey}.station`;
  }

  private stationStashKey(owner: string): string {
    return `${this.storageKey}.station:${owner}`;
  }

  private readStorage(key: string): string | null {
    try {
      return this.storage?.getItem(key) ?? null;
    } catch {
      return null;
    }
  }

  private writeStorage(key: string, value: string): void {
    try {
      this.storage?.setItem(key, value);
    } catch (error) {
      log.api('Failed to save open chats for this Station:', error);
    }
  }

  /**
   * Writes a pending debounced save now. A reload inside the 300 ms window
   * otherwise restores the state from before the last change: for an
   * approval pick that is an OLDER, possibly looser pick (#2334).
   */
  flushPendingSave = (): boolean => {
    if (!this.saveTimer) return false;
    clearTimeout(this.saveTimer);
    this.saveTimer = null;
    return this.saveToStorage();
  };

  /**
   * Flushes on the page lifecycle events that precede a reload, navigation
   * or tab discard: `pagehide`, and `visibilitychange` to hidden (the last
   * event a mobile browser reliably delivers). Returns the unsubscribe.
   */
  flushOnPageHide(
    target: Pick<Window, 'addEventListener' | 'removeEventListener'>,
    doc: Pick<
      Document,
      'addEventListener' | 'removeEventListener' | 'visibilityState'
    >,
  ): () => void {
    const onVisibility = () => {
      if (doc.visibilityState === 'hidden') this.flushPendingSave();
    };
    target.addEventListener('pagehide', this.flushPendingSave);
    doc.addEventListener('visibilitychange', onVisibility);
    return () => {
      target.removeEventListener('pagehide', this.flushPendingSave);
      doc.removeEventListener('visibilitychange', onVisibility);
    };
  }

  private debouncedSave = () => {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
    }
    this.saveTimer = setTimeout(() => {
      this.saveToStorage();
      this.saveTimer = null;
    }, 300);
  };

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = () => this.snapshot;

  async migratePeerChat(
    sessionId: string,
    connection: StationConnection,
    options: { confirmedRecovery: boolean },
  ): Promise<void> {
    if (options?.confirmedRecovery !== true)
      throw new Error(
        'Confirm the new Station connection before restoring this chat.',
      );
    const original = this.chats[sessionId];
    if (!original?.peerChat || original.stationBinding) return;
    const [{ outboundDispatch }, { migratePeerChatState }] = await Promise.all([
      import('../lib/outboundQueue'),
      import('../lib/peer-chat-migration'),
    ]);
    const updates = await migratePeerChatState(sessionId, original, connection);
    const latest = this.chats[sessionId];
    if (
      !latest ||
      latest.stationBinding ||
      latest.peerChat !== original.peerChat
    )
      return;
    // Preserve edits made while importing. No asynchronous gap before the write.
    if (updates.queuedMessageMetadata?.[0] && updates.queuedMessages?.[0]) {
      const metadata = updates.queuedMessageMetadata[0];
      const content = updates.queuedMessages[0];
      const alreadyQueued = latest.queuedMessageMetadata?.some(
        (entry) => entry.id === metadata.id,
      );
      updates.queuedMessages = alreadyQueued
        ? latest.queuedMessages
        : [content, ...latest.queuedMessages];
      updates.queuedMessageMetadata = alreadyQueued
        ? latest.queuedMessageMetadata
        : [metadata, ...(latest.queuedMessageMetadata ?? [])];
    }
    this.chats[sessionId] = { ...latest, ...updates };
    if (!this.saveToStorage()) {
      this.chats[sessionId] = latest;
      this.notify(false);
      throw new Error(
        'The paired chat migration could not be saved. Retry to continue.',
      );
    }
    this.notify(false);
    await outboundDispatch.activateLegacyImports(
      sessionId,
      outboundStationIdentity(connection),
      this.chats[sessionId]?.conversationId,
    );
  }

  /** Recover the crash after chat write, or persist a chat restored from its row. */
  async recoverLegacyImports(connection: StationConnection): Promise<void> {
    const { outboundDispatch, rowBelongsToStation } = await import(
      '../lib/outboundQueue'
    );
    const station = outboundStationIdentity(connection);
    const rows = await outboundDispatch.snapshot();
    if (!connection.isCurrent()) return;
    const chats = this.forStation(connection).getSnapshot();
    const eligible = rows.filter(
      (row) =>
        row.legacyImport &&
        rowBelongsToStation(row, station) &&
        chats[row.sessionId]?.conversationId ===
          (row.conversationId ?? row.sessionId),
    );
    if (!eligible.length) return;
    if (!this.saveToStorage())
      throw new Error(
        'The restored chat could not be saved. Retry to continue.',
      );
    for (const row of eligible)
      await outboundDispatch.activateLegacyImports(
        row.sessionId,
        station,
        row.conversationId ?? row.sessionId,
      );
  }

  /** Capture a single-use seed capability for this exact composer draft. */
  captureComposerDraft(sessionId: string) {
    if (!this.chats[sessionId]) return null;
    const revision = this.draftRevisions.get(sessionId) ?? {};
    this.draftRevisions.set(sessionId, revision);
    return Object.freeze({
      isCurrent: () =>
        Boolean(this.chats[sessionId]) &&
        this.draftRevisions.get(sessionId) === revision,
      replaceInputIfUnchanged: (input: string): boolean => {
        if (
          !this.chats[sessionId] ||
          this.draftRevisions.get(sessionId) !== revision
        )
          return false;
        this.updateChat(sessionId, { input });
        return true;
      },
    });
  }

  /**
   * Locate the durable chat that owns an execution-session event. Runtime
   * events intentionally retain their exact child `threadId`; this lookup is
   * the UI projection seam that lets a conversation tab consume those events
   * without rewriting their provenance.
   */
  getChatForExecutionSession(
    sessionId: string,
    station?: StationStateScope,
  ): ChatUIState | undefined {
    const key = this.getChatKeyForExecutionSession(sessionId, station);
    return key ? this.chats[key] : undefined;
  }

  /** Durable store key for an exact execution-session identity. */
  getChatKeyForExecutionSession(
    sessionId: string,
    station?: StationStateScope,
  ): string | undefined {
    if (
      this.chats[sessionId] &&
      chatBelongsToStation(this.chats[sessionId], station)
    )
      return sessionId;
    // Live ownership can read storage. Check it only for matching IDs.
    return Object.keys(this.chats).find((key) => {
      const chat = this.chats[key];
      return (
        (chat.currentSessionId === sessionId ||
          chat.conversationId === sessionId) &&
        chatBelongsToStation(chat, station)
      );
    });
  }

  /** A stream carries its owner through delayed handlers and callbacks. */
  forStation(station?: StationStateScope) {
    const keyFor = (id: string) =>
      this.getChatKeyForExecutionSession(id, station);
    return {
      station,
      getSnapshot: () =>
        Object.fromEntries(
          Object.entries(this.getSnapshot()).filter(([, chat]) =>
            chatBelongsToStation(chat, station),
          ),
        ),
      getChatKeyForExecutionSession: keyFor,
      getChatForExecutionSession: (id: string) =>
        this.getChatForExecutionSession(id, station),
      updateChat: (id: string, updates: Partial<ChatUIState>) => {
        const key = keyFor(id);
        if (key) this.updateChat(key, updates, station);
      },
      addEphemeralMessage: (
        id: string,
        message: Parameters<ActiveChatsStore['addEphemeralMessage']>[1],
      ) => {
        const key = keyFor(id);
        if (key) this.addEphemeralMessage(key, message);
      },
      clearEphemeralMessages: (id: string) => {
        const key = keyFor(id);
        if (key) this.clearEphemeralMessages(key);
      },
      assignConversationId: (id: string, conversationId: string) => {
        const key = keyFor(id);
        if (key) this.assignConversationId(key, conversationId);
      },
      applyConversationActivity: (
        activity: ConversationTurnActivity | undefined,
      ) => this.applyConversationActivity(activity, station),
    };
  }

  /** Host authority teardown retires every retained Station observation. */
  clearAllConversationActivity() {
    this.activityByConversation.clear();
    for (const [key, chat] of Object.entries(this.chats)) {
      this.chats[key] = {
        ...chat,
        conversationActivity: undefined,
        orchestrationTurnOpen: undefined,
        openTurnStartedAt: undefined,
        sendAwaitingTurnStart: undefined,
        sendAwaitingPriorTurnId: undefined,
        stopSettledTurnId: undefined,
      };
    }
    this.notify(false);
  }

  setBackendMessagesResolver(
    resolver: (
      agentSlug: string,
      conversationId: string,
    ) => BackendTimestampMessage[],
  ) {
    this.getBackendMessages = resolver;
  }

  /**
   * #2309: the one seam every carrier feeds (snapshot rows, stream bindings,
   * the event window, the sessions list, the conversation list, the open
   * resolution). Keeps the newest record per conversation and hands it to
   * every chat on that conversation; an older copy is dropped. Notifies only
   * when a chat's record actually changed.
   */
  applyConversationActivity(
    activity: ConversationTurnActivity | undefined,
    station?: StationStateScope,
  ) {
    if (!activity || (station && !station.isCurrent())) return;
    const activityKey = JSON.stringify([
      stationStateKey(station?.binding),
      activity.conversationId,
    ]);
    const known = this.activityByConversation.get(activityKey);
    const newest = newerConversationActivity(known, activity);
    if (!newest || newest === known) return;
    this.activityByConversation.set(activityKey, newest);
    let changed = false;
    for (const [key, chat] of Object.entries(this.chats)) {
      if (
        chat.conversationId !== activity.conversationId ||
        !chatBelongsToStation(chat, station)
      )
        continue;
      const { chat: next } = mergeChatUpdates(chat, {
        conversationActivity: newest,
      });
      if (next.conversationActivity === chat.conversationActivity) continue;
      this.chats[key] = next;
      changed = true;
    }
    if (changed) this.notify(false);
  }

  /**
   * The name a person gave a conversation, from any device, titles every open
   * chat on it; once cleared, those chats take the automatic title back. Any
   * other title an open chat holds is left alone.
   */
  applyConversationName(session: {
    conversationId?: string;
    displayTitle?: string;
    titleSource?: 'user';
  }) {
    const title = session.displayTitle;
    if (!session.conversationId || !title) return;
    const titleByPerson = session.titleSource === 'user' || undefined;
    let changed = false;
    for (const [key, chat] of Object.entries(this.chats)) {
      if (
        chat.conversationId !== session.conversationId ||
        !chatBelongsToStation(chat, undefined) ||
        !(titleByPerson || chat.titleByPerson) ||
        (chat.title === title && chat.titleByPerson === titleByPerson)
      )
        continue;
      this.chats[key] = { ...chat, title, titleByPerson };
      changed = true;
    }
    if (changed) this.notify(true);
  }

  /**
   * #2309: forget every server record. Records are per Station: after the
   * tab's authority changes, another Station's sequences are not comparable,
   * and keep-newest would otherwise reject its lower ones for the tab's life.
   */
  clearConversationActivity(station?: StationStateScope) {
    const partition = stationStateKey(station?.binding);
    for (const key of this.activityByConversation.keys()) {
      if (JSON.parse(key)[0] === partition)
        this.activityByConversation.delete(key);
    }
    let changed = false;
    for (const [key, chat] of Object.entries(this.chats)) {
      if (!chatBelongsToStation(chat, station)) continue;
      if (
        !chat.conversationActivity &&
        chat.openTurnStartedAt === undefined &&
        chat.orchestrationTurnOpen === undefined
      )
        continue;
      this.chats[key] = {
        ...chat,
        conversationActivity: undefined,
        sendAwaitingTurnStart: undefined,
        sendAwaitingPriorTurnId: undefined,
        stopSettledTurnId: undefined,
        // With the record gone, the older-server fallback would read these:
        // the previous Station's turn fold and its witnessed turn start. They
        // are just as foreign, so the chat reads unknown (no duration, no
        // borrowed liveness) until the new Station reports.
        orchestrationTurnOpen: undefined,
        openTurnStartedAt: undefined,
      };
      changed = true;
    }
    if (changed) this.notify(false);
  }

  /** The newest record this store holds for a conversation. */
  private getConversationActivity(
    conversationId: string | undefined,
    binding?: ChatUIState['stationBinding'],
  ): ConversationTurnActivity | undefined {
    return conversationId
      ? this.activityByConversation.get(
          JSON.stringify([stationStateKey(binding), conversationId]),
        )
      : undefined;
  }

  /** A chat that names a conversation adopts the newest record already held. */
  private withKnownActivity(chat: ChatUIState): ChatUIState {
    if (
      chat.stationBindingInvalid ||
      (!chat.stationBinding &&
        (chat.peerChat !== undefined || chat.peerChatInvalid))
    )
      return chat;
    const known = this.getConversationActivity(
      chat.conversationId,
      chat.stationBinding,
    );
    if (!known || known === chat.conversationActivity) return chat;
    const { chat: next } = mergeChatUpdates(chat, {
      conversationActivity: known,
    });
    return next;
  }

  private notify = (persist = false) => {
    this.snapshot = { ...this.chats };
    if (persist) {
      this.debouncedSave();
    }
    this.listeners.forEach((listener) => listener());
  };

  initChat(sessionId: string, metadata?: ActiveChatMetadata) {
    if (this.chats[sessionId]) {
      return;
    }
    // archive#1795: stamp the real creation time through the store's own
    // clock (already the single source of truth `now` used everywhere else
    // in this store) rather than letting `createDefaultChatState` fall back
    // to its own `Date.now` default — keeps every store-created chat on
    // one clock, real or fake, including in tests that inject `now`.
    this.chats[sessionId] = this.withKnownActivity(
      createDefaultChatState(metadata, this.now()),
    );
    this.draftRevisions.set(sessionId, {});
    for (const id of [
      sessionId,
      metadata?.conversationId,
      metadata?.currentSessionId,
    ]) {
      if (id) backgroundTasksStore.retainChat(id, metadata?.stationBinding);
    }
    this.notify(true);
  }

  updateChat(
    sessionId: string,
    updates: Partial<ChatUIState>,
    station?: StationStateScope,
  ) {
    const targetSessionId =
      !station && this.chats[sessionId]
        ? sessionId
        : this.getChatKeyForExecutionSession(sessionId, station);
    const current = targetSessionId ? this.chats[targetSessionId] : undefined;
    if (!current) {
      return;
    }
    const replacesStream =
      Object.hasOwn(updates, 'streamingMessage') &&
      (updates.streamingMessage === undefined ||
        (updates.streamingMessage.content === '' &&
          updates.streamingMessage.contentParts?.length === 0));
    // Flush the last unterminated line before any lifecycle path drops its
    // stream. An explicit artifact from a transcript/terminal fold wins.
    if (
      current.streamingMessage &&
      (replacesStream || updates.orchestrationTurnOpen === false) &&
      !Object.hasOwn(updates, 'planArtifact')
    ) {
      updates = {
        ...updates,
        planArtifact: derivePlanArtifactFromStreamingState(current),
      };
    }
    const { chat, shouldPersist, droppedQueuedMessages } = mergeChatUpdates(
      current,
      updates,
    );
    // A turn-bound notice goes with the turn state it described.
    const next = settleEphemeralMessages(this.withKnownActivity(chat));
    this.chats[targetSessionId!] = next;
    if (
      next.conversationId !== current.conversationId ||
      next.currentSessionId !== current.currentSessionId
    ) {
      for (const id of [next.conversationId, next.currentSessionId]) {
        if (id) backgroundTasksStore.retainChat(id, next.stationBinding);
      }
      for (const id of [current.conversationId, current.currentSessionId]) {
        if (
          id &&
          !Object.values(this.chats).some(
            (candidate) =>
              stationStateKey(candidate.stationBinding) ===
                stationStateKey(current.stationBinding) &&
              (candidate.conversationId === id ||
                candidate.currentSessionId === id),
          )
        )
          backgroundTasksStore.forgetChat(id, current.stationBinding);
      }
    }
    if (
      chat.conversationActivity &&
      chat.conversationActivity !== current.conversationActivity
    ) {
      // A record that arrived through a direct update (an open-resolution
      // patch) is the newest this store has seen for that conversation too.
      const known = this.activityByConversation.get(
        JSON.stringify([
          stationStateKey(chat.stationBinding),
          chat.conversationActivity.conversationId,
        ]),
      );
      const newest = newerConversationActivity(
        known,
        chat.conversationActivity,
      );
      if (newest) {
        this.activityByConversation.set(
          JSON.stringify([
            stationStateKey(chat.stationBinding),
            newest.conversationId,
          ]),
          newest,
        );
      }
    }
    if (
      Object.hasOwn(updates, 'input') ||
      Object.hasOwn(updates, 'attachments') ||
      Object.hasOwn(updates, 'attachmentStages')
    ) {
      this.draftRevisions.set(targetSessionId!, {});
    }
    // review: a bounded queue that discards silently is the same
    // loss the ceiling exists to make safe. Say what was dropped, with the
    // text, so it can be copied back out.
    if (droppedQueuedMessages.length > 0) {
      this.appendSystemNotice(
        sessionId,
        `This chat can hold ${QUEUED_MESSAGES_MAX_COUNT} queued follow-ups; the oldest ${
          droppedQueuedMessages.length === 1
            ? 'one was'
            : `${droppedQueuedMessages.length} were`
        } removed to make room.\nRemoved: ${droppedQueuedMessages.join('\nRemoved: ')}`,
      );
    }
    this.notify(shouldPersist);
  }

  /**
   * A system notice on one chat, without going through `addEphemeralMessage`'s
   * public notify (the callers below are already inside their own
   * notify cycle, and a second one would render an intermediate state).
   */
  private appendSystemNotice(sessionId: string, content: string) {
    const chat = this.chats[sessionId];
    if (!chat) return;
    const next = createEphemeralMessageState(
      chat,
      // Both callers echo text that survives nowhere else.
      { role: 'system', content, endsWhen: 'dismissed' },
      this.now,
      this.randomId,
      chatBelongsToStation(chat) ? this.getBackendMessages : () => [],
      chat.conversationId ?? sessionId,
    );
    if (next) this.chats[sessionId] = next;
  }

  removeChat(sessionId: string) {
    const removed = this.chats[sessionId];
    delete this.chats[sessionId];
    this.draftRevisions.delete(sessionId);
    // A chat re-created under the same id is a different chat, and is owed its
    // own storage-refusal notice.
    this.storageFailureReportedFor.delete(sessionId);
    if (
      removed &&
      chatBelongsToStation(removed) &&
      removed.agentSlug &&
      removed.conversationId &&
      !Object.values(this.chats).some(
        (chat) =>
          chatBelongsToStation(chat) &&
          chat.agentSlug === removed.agentSlug &&
          chat.conversationId === removed.conversationId,
      )
    )
      conversationsStore.forgetConversation(
        removed.agentSlug,
        removed.conversationId,
      );
    for (const id of new Set([
      sessionId,
      removed?.conversationId,
      removed?.currentSessionId,
    ])) {
      if (
        id &&
        !Object.entries(this.chats).some(
          ([key, candidate]) =>
            stationStateKey(candidate.stationBinding) ===
              stationStateKey(removed?.stationBinding) &&
            (key === id ||
              candidate.conversationId === id ||
              candidate.currentSessionId === id),
        )
      )
        backgroundTasksStore.forgetChat(id, removed?.stationBinding);
    }
    for (const listener of this.chatRemovedListeners) listener(sessionId);
    this.notify(true);
  }

  private readonly chatRemovedListeners = new Set<(chatKey: string) => void>();

  /**
   * #2456 R5: state keyed by the chat's execution sessions (the child-work
   * registry) must be dropped when the chat closes; after removal those
   * sessions no longer resolve to any chat, so nothing else could reach it.
   */
  onChatRemoved(listener: (chatKey: string) => void): () => void {
    this.chatRemovedListeners.add(listener);
    return () => this.chatRemovedListeners.delete(listener);
  }

  clearInput(sessionId: string) {
    const current = this.chats[sessionId];
    if (!current) {
      return;
    }
    this.chats[sessionId] = clearInputState(current);
    this.draftRevisions.set(sessionId, {});
    this.notify(false);
  }

  navigateHistoryUp(sessionId: string) {
    const chat = this.chats[sessionId];
    if (!chat) {
      return;
    }
    const next = navigateHistoryUpState(chat);
    if (!next) {
      return;
    }
    this.chats[sessionId] = next;
    this.draftRevisions.set(sessionId, {});
    this.notify(false);
  }

  navigateHistoryDown(sessionId: string) {
    const chat = this.chats[sessionId];
    if (!chat) {
      return;
    }
    const next = navigateHistoryDownState(chat);
    if (!next) {
      return;
    }
    this.chats[sessionId] = next;
    this.draftRevisions.set(sessionId, {});
    this.notify(false);
  }

  addEphemeralMessage(
    sessionId: string,
    message: {
      role: 'user' | 'assistant' | 'system';
      content: string;
      /** What ends this notice (`EphemeralEnd`); every producer names one. */
      endsWhen: EphemeralEnd;
      attachments?: any[];
      action?: {
        label: string;
        handler: () => void;
        /** Ask first with the shared unconfirmed-message discard. */
        confirm?: 'unconfirmed-discard';
      };
      sendFailure?: boolean;
      deliveryNotice?: import('../utils/messageDeliveryState').ConversationDeliveryNotice;
      queuedRetry?: boolean;
      childWorkKey?: string;
      extensionStatus?: 'compaction' | 'clear';
      backgroundTaskNotice?: BackgroundTaskNotice;
    },
  ) {
    const chat = this.chats[sessionId];
    if (!chat) {
      return;
    }
    const backendConversationId = chat.conversationId ?? sessionId;
    const next = createEphemeralMessageState(
      chat,
      message,
      this.now,
      this.randomId,
      chatBelongsToStation(chat) ? this.getBackendMessages : () => [],
      backendConversationId,
    );
    if (!next) {
      return;
    }
    this.chats[sessionId] = next;
    this.notify(true);
  }

  clearEphemeralMessages(sessionId: string) {
    const chat = this.chats[sessionId];
    if (!chat) {
      return;
    }
    this.chats[sessionId] = clearEphemeralMessagesState(chat);
    this.notify(true);
  }

  assignConversationId(sessionId: string, conversationId: string) {
    const chat = this.chats[sessionId];
    if (!chat) {
      return;
    }
    this.chats[sessionId] = this.withKnownActivity(
      assignConversationIdState(chat, conversationId),
    );
    backgroundTasksStore.retainChat(conversationId, chat.stationBinding);
    // This is the transition from an ephemeral tab to a durable conversation.
    // Persist it synchronously so an immediate reload/navigation cannot lose
    // the session while the ordinary 300 ms coalescing timer is still pending.
    this.saveToStorage();
    // archive#1311 `HomeWorkItem.id` for this chat
    // reads as `sessionId` (the store key) until now and as `conversationId`
    // from this point on — a snooze set during that window was written
    // under the old id and would otherwise silently stop matching. Migrate
    // it to the new key at the exact moment of promotion, the one place
    // both ids are known together.
    try {
      const oldKey = conversationStateKey(chat.stationBinding, sessionId);
      const newKey = conversationStateKey(chat.stationBinding, conversationId);
      const pairs = [[oldKey, newKey]] as const;
      migrateSnoozeKeys(pairs, this.now());
      migrateInboxPins(pairs);
      migrateInboxDismissals(pairs);
    } catch {
      /* ignore — snooze migration is a convenience, never load-bearing for
       * chat state itself. */
    }
    this.notify(false);
  }

  removeQueuedMessage(sessionId: string, index: number) {
    const chat = this.chats[sessionId];
    if (!chat) {
      return;
    }
    this.chats[sessionId] = removeQueuedMessageState(chat, index);
    // review: the queue is persisted content, so every edit to it
    // has to schedule a write — reorder/edit/remove/clear included, or a
    // reload restores a queue the user has already changed.
    this.notify(true);
  }

  editQueuedMessage(sessionId: string, index: number, newContent: string) {
    const chat = this.chats[sessionId];
    if (!chat) {
      return;
    }
    this.chats[sessionId] = editQueuedMessageState(chat, index, newContent);
    // review: the queue is persisted content, so every edit to it
    // has to schedule a write — reorder/edit/remove/clear included, or a
    // reload restores a queue the user has already changed.
    this.notify(true);
  }

  reorderQueuedMessage(sessionId: string, fromIndex: number, toIndex: number) {
    const chat = this.chats[sessionId];
    if (!chat) {
      return;
    }
    this.chats[sessionId] = reorderQueuedMessageState(chat, fromIndex, toIndex);
    // review: the queue is persisted content, so every edit to it
    // has to schedule a write — reorder/edit/remove/clear included, or a
    // reload restores a queue the user has already changed.
    this.notify(true);
  }

  clearQueue(sessionId: string) {
    const chat = this.chats[sessionId];
    if (!chat) {
      return;
    }
    this.chats[sessionId] = clearQueueState(chat);
    // review: the queue is persisted content, so every edit to it
    // has to schedule a write — reorder/edit/remove/clear included, or a
    // reload restores a queue the user has already changed.
    this.notify(true);
  }

  addToInputHistory(sessionId: string, input: string) {
    const chat = this.chats[sessionId];
    if (!chat) {
      return;
    }
    this.chats[sessionId] = appendInputHistory(chat, input);
    this.notify(true);
  }
}

export const activeChatsStore = new ActiveChatsStore();
conversationsStore.setActiveConversationReader((key) =>
  Object.values(activeChatsStore.getSnapshot()).some(
    (chat) =>
      chat.agentSlug &&
      chat.conversationId &&
      key === `messages:${chat.agentSlug}:${chat.conversationId}`,
  ),
);
if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  activeChatsStore.flushOnPageHide(window, document);
}
