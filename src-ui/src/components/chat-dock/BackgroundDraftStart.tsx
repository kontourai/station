import { useEffect, useMemo, useRef, useState } from 'react';
import { activeChatsStore } from '../../contexts/active-chats-store';
import { useChatInput } from '../../hooks/useChatInput';
import { hasUploadsInFlight } from '../../hooks/useComposerAttachments';
import { useChatDockViewModel } from './useChatDockViewModel';

type HeldStart = {
  sessionId: string;
  prompt?: string;
  files?: File[];
};

export type BackgroundDraftStartRequest = HeldStart & {
  isCurrent: () => boolean;
  abandon: (reason?: string, changed?: true) => void;
  run: (send: ReturnType<typeof useChatInput>['handleSend']) => void;
};

function stagedStartFiles(
  input: Pick<
    ReturnType<typeof useChatInput>,
    'attachmentStages' | 'attachmentError' | 'sendBlockedReason'
  >,
) {
  if (hasUploadsInFlight(input.attachmentStages)) return 'waiting';
  return input.attachmentError ||
    input.sendBlockedReason ||
    input.attachmentStages.some((stage) => stage.state !== 'complete')
    ? 'refused'
    : 'ready';
}

type ChatInputOptions = Parameters<typeof useChatInput>[0];
type ChatView = ReturnType<typeof useChatDockViewModel>;

export function useDockChatInput({
  chat,
  sessionId,
  apiBase,
  mentionAuthority,
  mentionRequestScope,
  ...options
}: Pick<
  ChatInputOptions,
  | 'sessionId'
  | 'apiBase'
  | 'mentionAuthority'
  | 'mentionRequestScope'
  | 'onAuthError'
  | 'onSessionMigrate'
  | 'onOpenNewChat'
  | 'isChatVisible'
  | 'showSendFailureToast'
> & {
  chat: ChatView;
}) {
  const {
    activeSessionForHook: session,
    activeOrchestrationSession,
    agentDefaultModelId,
    bindingStatus,
    chatEngineConnection,
    conversationConnection: connection,
    effectiveModels,
    fileAttachmentsSupported,
    imageAttachmentCaveat,
    imageAttachmentRefusal,
    modelSupportsAttachments,
    modelsStale,
    sessionDisplayCwd,
  } = chat;
  const attachmentCapabilities = useMemo(
    () => ({
      images: modelSupportsAttachments,
      files: fileAttachmentsSupported,
      imageRefusal: imageAttachmentRefusal,
      imageCaveat: imageAttachmentCaveat,
    }),
    [
      modelSupportsAttachments,
      fileAttachmentsSupported,
      imageAttachmentRefusal,
      imageAttachmentCaveat,
    ],
  );
  return useChatInput({
    ...options,
    apiBase: connection?.targetApiBase ?? apiBase,
    connection,
    sessionId,
    conversationId: session?.conversationId,
    agentSlug: session?.agentSlug || null,
    orchestrationSession: activeOrchestrationSession,
    agentDefaultModel: agentDefaultModelId,
    defaultModelSource: session?.defaultModelSource,
    bindingStatus,
    runtimeConnection: chatEngineConnection,
    availableModels: effectiveModels,
    modelsStale,
    attachmentCapabilities,
    workingDirectory: sessionDisplayCwd,
    mentionRequestScope: connection
      ? { ...connection.requestScope, isCurrent: connection.isCurrent }
      : mentionRequestScope,
    mentionAuthority:
      connection?.routeKind && connection.routeKind !== 'host'
        ? null
        : mentionAuthority,
  });
}

export function useHeldStart<Start extends HeldStart>(
  start: Start | null,
  session: ChatView['activeSessionForHook'],
  connection: ChatView['conversationConnection'],
  input: ReturnType<typeof useChatInput>,
  {
    isCurrent,
    abandon,
    run,
  }: {
    isCurrent: (start: Start) => boolean;
    abandon: (start: Start, reason?: string, changed?: true) => void;
    run: (start: Start) => void;
  },
) {
  const owner = useRef<{
    start: Start;
    stage?: object;
    claimed?: true;
  }>(null);
  const [readStage, setReadStage] = useState<object>();

  useEffect(() => {
    if (!start) {
      owner.current = null;
      return;
    }
    if (owner.current?.start !== start) owner.current = { start };
    const claim = owner.current;
    if (claim.claimed) return;
    const stop = (reason?: string, changed?: true) => {
      claim.claimed = true;
      abandon(start, reason, changed);
    };
    if (!isCurrent(start)) {
      stop('The start changed before the message was sent.');
      return;
    }
    if (session?.id !== start.sessionId) return;
    if (
      connection?.isCurrent() === false ||
      (!connection &&
        session.stationBinding &&
        session.stationBinding.affinity.kind !== 'host')
    )
      return;
    if (start.files?.length) {
      if (!claim.stage) {
        const stage = {};
        claim.stage = stage;
        void input.selectAttachmentFiles(start.files).then(
          () => {
            if (owner.current === claim && !claim.claimed) setReadStage(stage);
          },
          () => {
            if (owner.current === claim && !claim.claimed)
              stop('The files could not be attached.');
          },
        );
      }
      if (claim.stage !== readStage) return;
      const files = stagedStartFiles(input);
      if (files === 'waiting') return;
      if (files === 'refused') {
        stop(
          input.attachmentError ??
            input.sendBlockedReason ??
            'A file did not finish uploading.',
        );
        return;
      }
    }
    if (start.prompt !== undefined && input.sendBlockedReason) return;
    if (start.prompt !== undefined && input.input !== start.prompt) {
      stop('The chat draft changed before the start.', true);
      return;
    }
    claim.claimed = true;
    run(start);
  }, [abandon, connection, input, isCurrent, run, session, readStage, start]);
}

export function watchStartDelivery(
  sessionId: string,
  turnId: string,
  lifetime: AbortSignal,
  isCurrent: () => boolean,
  settled: (outcome: 'accepted' | 'not-sent') => void,
) {
  let watching = true;
  const stop = () => {
    watching = false;
    unsubscribe();
    lifetime.removeEventListener('abort', stop);
  };
  const check = () => {
    if (!watching) return;
    const chat = activeChatsStore.getSnapshot()[sessionId];
    if (!chat || !isCurrent()) return stop();
    const outcome =
      chat.deliveryChecks?.[turnId] === 'started'
        ? 'accepted'
        : chat.outboundQueuedTurns?.some(
              (row) =>
                row.clientTurnId === turnId &&
                row.status === 'failed' &&
                row.deliveryCheck?.outcome === 'not-received',
            )
          ? 'not-sent'
          : undefined;
    if (!outcome) return;
    stop();
    settled(outcome);
  };
  const unsubscribe = activeChatsStore.subscribe(check);
  lifetime.addEventListener('abort', stop, { once: true });
  queueMicrotask(check);
  return stop;
}

/** A start owns a composer sender without taking over the dock reader. */
export function BackgroundDraftStart({
  request,
  view,
  ...options
}: Pick<
  ChatInputOptions,
  'apiBase' | 'mentionAuthority' | 'mentionRequestScope' | 'onAuthError'
> & {
  request: BackgroundDraftStartRequest;
  view: Parameters<typeof useChatDockViewModel>[0];
}) {
  const chat = useChatDockViewModel({
    ...view,
    activeSessionId: request.sessionId,
    readSessionGit: false,
  });
  const session = chat.activeSessionForHook;
  const connection = chat.conversationConnection;
  const input = useDockChatInput({
    ...options,
    chat,
    sessionId: session?.id ?? null,
    isChatVisible: false,
    showSendFailureToast: false,
  });
  useHeldStart(request, session, connection, input, {
    isCurrent: request.isCurrent,
    abandon: (_start, reason, changed) => request.abandon(reason, changed),
    run: () => request.run(input.handleSend),
  });

  return null;
}
