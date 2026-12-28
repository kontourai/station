import { useEffect, useRef, useState } from 'react';
import { useChatStationConnection } from '../../connections/use-chat-station-connection';
import type { ChatUIState } from '../../contexts/active-chats-state';
import { activeChatsStore } from '../../contexts/active-chats-store';
import { useWorkObservation } from '../../contexts/work-observation';
import { resumeHeldQueueDrain } from '../../hooks/orchestration/queueDrain';
import {
  type SelectableModel,
  sanitizeRuntimeOptionsForModel,
} from '../../utils/modelCapabilities';
import { nameOneModel } from '../../utils/modelNames';
import { connectionMayStart } from '../../utils/readiness-wait';
import { useOptionalConversationConnection } from '../conversation/ConversationConnectionContext';

export interface ConversationOpenRevalidatorProps {
  sessionId: string;
  conversationId: string;
  apiBase: string;
  updateChat: (sessionId: string, patch: Partial<ChatUIState>) => void;
  availableModels?: SelectableModel[];
  modelsLoading?: boolean;
  /** The list is not confirmed: unknown, never empty. */
  modelsStale?: boolean;
  /** A read that would confirm it is under way. */
  modelsChecking?: boolean;
  /** The list can show that a model is offered, never that it is gone. */
  modelsPartial?: boolean;
  canModelSelect?: boolean;
  catalogProvider?: string;
  catalogConnectionId?: string;
  agents?: readonly { slug: string; name?: string }[];
  modelConnections?: readonly {
    id: string;
    type: string;
    enabled?: boolean;
    status?: string;
  }[];
}

type OpenController = typeof import('./conversationOpenController');

interface LandedOpen {
  controller: OpenController;
  resolution: Awaited<
    ReturnType<OpenController['resolveConversationOpenAuthoritatively']>
  >;
  /** True once the effect that read it was cleaned up. */
  cancelled: () => boolean;
  /**
   * False once the answer no longer describes now: its read was superseded
   * (a stream epoch change, a newer read of this conversation).
   */
  current: () => boolean;
}

/** Re-proves a persisted child binding before the surrounding pane mutates. */
export function ConversationOpenRevalidator({
  sessionId,
  conversationId,
  apiBase,
  updateChat,
  availableModels,
  modelsLoading,
  modelsStale,
  modelsChecking,
  modelsPartial,
  canModelSelect,
  catalogProvider,
  catalogConnectionId,
  agents,
  modelConnections,
}: ConversationOpenRevalidatorProps) {
  const target = useOptionalConversationConnection();
  const chat = activeChatsStore.getSnapshot()[sessionId];
  const { connection, unavailable, resolving } = useChatStationConnection(
    chat,
    target?.station,
  );
  apiBase = connection?.targetApiBase ?? apiBase;
  const observation = useWorkObservation(conversationId, connection);
  // The landed `/open` answer. The read below is keyed on the conversation and
  // its connection only; the model catalog arriving or changing identity
  // re-applies this answer instead of cancelling and re-sending the read.
  const [landed, setLanded] = useState<LandedOpen>();
  // Bumped to re-read when the answer held for a loading catalog went stale.
  const [readGeneration, setReadGeneration] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: readGeneration is a re-read trigger, not a value the read uses.
  useEffect(() => {
    if (resolving) return;
    if (unavailable) {
      updateChat(sessionId, {
        stationConnectionUnavailable: true,
        conversationOpenPending: false,
        conversationOpenFailed: true,
      });
      return;
    }
    let cancelled = false;
    setLanded(undefined);
    const read = observation?.read(conversationId, 'open', () => !cancelled);
    const acceptAnswer = () => {
      if (cancelled || connection?.isCurrent() === false) return false;
      if (read?.current() !== false) return true;
      const current = activeChatsStore.getSnapshot()[sessionId];
      if (
        current?.conversationOpenPending &&
        current.conversationId === conversationId
      ) {
        setReadGeneration((generation) => generation + 1);
      }
      return false;
    };
    void import('./conversationOpenController')
      .then(async (controller) => {
        if (!acceptAnswer()) return;
        const resolution =
          await controller.resolveConversationOpenAuthoritatively(
            conversationId,
            apiBase,
            observation,
            () => !cancelled && read?.current() !== false,
            ...(connection ? [connection] : []),
          );
        if (!acceptAnswer()) return;
        setLanded({
          controller,
          resolution,
          cancelled: () => cancelled,
          current: () => !cancelled && read?.current() !== false,
        });
      })
      .catch(() => {
        if (!acceptAnswer()) return;
        if (observation?.unavailable(conversationId) === undefined)
          read?.failed();
        updateChat(sessionId, {
          conversationOpenPending: false,
          conversationOpenFailed: true,
          currentSessionId: undefined,
          orchestrationSessionStarted: false,
        });
      });
    return () => {
      cancelled = true;
    };
  }, [
    observation,
    connection,
    unavailable,
    resolving,
    apiBase,
    conversationId,
    sessionId,
    updateChat,
    readGeneration,
  ]);

  // The answer bound while its model catalog was still loading: the child it
  // named, so a later child change re-reads instead of binding a stale answer.
  const heldForCatalog = useRef<{ landed: LandedOpen; child?: string }>(
    undefined,
  );
  // The answer already bound in full: a later catalog or agent-list change
  // has nothing left to reconcile, and must not re-read it.
  const appliedOpen = useRef<LandedOpen>(undefined);
  // But a chat marked pending again after that answer bound (a newer child
  // adopted in the same batch keeps this mounted) needs a fresh read: the
  // bound answer no longer settles it.
  useEffect(() => {
    if (!landed) return;
    const check = () => {
      if (appliedOpen.current !== landed || landed.cancelled()) return;
      if (
        activeChatsStore.getSnapshot()[sessionId]?.conversationOpenPending !==
        true
      )
        return;
      appliedOpen.current = undefined;
      setReadGeneration((generation) => generation + 1);
    };
    check();
    const unsubscribe = activeChatsStore.subscribe(check);
    return () => {
      unsubscribe();
    };
  }, [landed, sessionId]);
  useEffect(() => {
    if (!landed || landed.cancelled() || appliedOpen.current === landed) return;
    if (!landed.current()) {
      // The answer outlived its read (a held answer applied seconds later
      // could span a stream epoch change): read again instead.
      heldForCatalog.current = undefined;
      setReadGeneration((generation) => generation + 1);
      return;
    }
    const { controller, resolution } = landed;
    const previous = activeChatsStore.getSnapshot()[sessionId];
    const held =
      heldForCatalog.current?.landed === landed
        ? heldForCatalog.current
        : undefined;
    if (held && previous?.currentSessionId !== held.child) {
      // The chat moved to another child while the catalog loaded.
      heldForCatalog.current = undefined;
      setReadGeneration((generation) => generation + 1);
      return;
    }
    const sameChild = !controller.conversationExecutionChanged(
      resolution,
      previous,
    );
    // Do not discard a deliberate choice merely because its catalog is still
    // loading or being checked: bind the child now and leave the choice (and
    // the composer) pending; the catalog's arrival re-runs this without
    // another `/open`. A list nobody is checking any more (the read failed, or
    // a cached one was reused) can never settle that wait, so the choice then
    // stands unconfirmed and the engine has the last word when it is sent.
    const savedChoice = Boolean(sameChild && previous?.requestedModel);
    const awaitingCatalog =
      savedChoice &&
      Boolean(modelsLoading || (modelsStale && modelsChecking !== false));
    if (awaitingCatalog && held) return;
    const models =
      !modelsStale && canModelSelect
        ? (availableModels ?? []).filter(
            (model) =>
              model.available !== false &&
              // Station adds the chat's last model to the list. That is not
              // the engine offering it, unless the Session is running it.
              (!model.unlisted ||
                (resolution.status === 'resolved' &&
                  model.id === resolution.execution?.model)),
          )
        : [];
    const native =
      resolution.status === 'resolved' &&
      resolution.execution?.provider === 'station-agent';
    const allowedModelConnections = (modelConnections ?? []).filter(
      (connection) =>
        connection.enabled !== false &&
        connectionMayStart({ ...connection, enabled: true }),
    );
    const matches = models.filter(
      (model) =>
        model.id === previous?.requestedModel &&
        (!native ||
          (model.providerId &&
            allowedModelConnections.some(
              (connection) => connection.id === model.providerId,
            ) &&
            (!previous?.providerId ||
              previous.providerId === model.providerId))),
    );
    const selected = matches.length === 1 ? matches[0] : undefined;
    // Offered by two connections is not unavailable either: which one is
    // meant is unknown, and the send says so. Nor is a model the list has
    // under its other name ("opus" for "claude-opus-5-6").
    const chosen = previous?.requestedModel;
    const offeredByAnotherName =
      !selected &&
      Boolean(chosen) &&
      models.some((model) =>
        // What a short name stands for today, when the engine says.
        (model.resolvedModel
          ? [model.resolvedModel]
          : [model.id, model.originalId]
        ).some((name) => name && nameOneModel(chosen as string, name)),
      );
    const unconfirmedChoice =
      savedChoice &&
      !awaitingCatalog &&
      Boolean(
        modelsStale ||
          matches.length > 1 ||
          offeredByAnotherName ||
          (modelsPartial && !selected),
      );
    const modelProvider =
      native && selected?.providerId
        ? allowedModelConnections.find(
            (connection) => connection.id === selected.providerId,
          )
        : undefined;
    const actualAgent =
      resolution.status === 'resolved'
        ? resolution.execution?.agentId
        : undefined;
    const patch = controller.conversationOpenPatch(resolution, previous, {
      // Unknown, not empty, until the catalog is confirmed: the patch keeps
      // the saved choice rather than reporting it unavailable.
      ...(awaitingCatalog
        ? {}
        : unconfirmedChoice
          ? { unconfirmed: true }
          : { validModelIds: selected ? [selected.id] : [] }),
      ...(modelProvider
        ? {
            modelProvider: {
              id: modelProvider.id,
              type: modelProvider.type,
            },
          }
        : {}),
      validModelProviderIds: allowedModelConnections.map(
        (connection) => connection.id,
      ),
      provider: catalogProvider,
      engineConnectionId: catalogConnectionId,
      providerOptions: selected
        ? sanitizeRuntimeOptionsForModel(
            selected,
            previous?.requestedProviderOptions ?? {},
          )
        : {},
      agentName: agents?.find((agent) => agent.slug === actualAgent)?.name,
    });
    updateChat(sessionId, {
      ...(previous?.stationConnectionUnavailable
        ? { stationConnectionUnavailable: undefined }
        : {}),
      ...patch,
    });
    if (patch.conversationOpenPending) {
      heldForCatalog.current = {
        landed,
        child: activeChatsStore.getSnapshot()[sessionId]?.currentSessionId,
      };
      return;
    }
    heldForCatalog.current = undefined;
    appliedOpen.current = landed;
    // #2309: a turn end that arrived while this binding was being
    // re-proved held its queued follow-up; now that the chat is writable
    // again, send it.
    resumeHeldQueueDrain(apiBase, sessionId, connection);
  }, [
    landed,
    connection,
    apiBase,
    sessionId,
    updateChat,
    availableModels,
    modelsLoading,
    modelsStale,
    modelsChecking,
    modelsPartial,
    canModelSelect,
    catalogProvider,
    catalogConnectionId,
    agents,
    modelConnections,
  ]);

  return null;
}
