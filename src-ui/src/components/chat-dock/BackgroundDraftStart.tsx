import { useEffect, useMemo, useRef, useState } from 'react';
import { useChatInput } from '../../hooks/useChatInput';
import { hasUploadsInFlight } from '../../hooks/useComposerAttachments';
import { useChatDockViewModel } from './useChatDockViewModel';

export type BackgroundDraftStartRequest = {
  sessionId: string;
  prompt?: string;
  files?: File[];
  isCurrent: () => boolean;
  abandon: (reason?: string) => void;
  run: (send: ReturnType<typeof useChatInput>['handleSend']) => void;
};

export function stagedStartFiles(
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
  const started = useRef(false);
  const staging = useRef(false);
  const [filesRead, setFilesRead] = useState(false);

  useEffect(() => {
    if (started.current) return;
    if (!request.isCurrent()) {
      started.current = true;
      request.abandon();
      return;
    }
    if (!session || (connection && !connection.isCurrent())) return;
    if (request.files?.length) {
      if (!staging.current) {
        staging.current = true;
        void input
          .selectAttachmentFiles(request.files)
          .finally(() => setFilesRead(true));
      }
      if (!filesRead) return;
      const files = stagedStartFiles(input);
      if (files === 'waiting') return;
      if (files === 'refused') {
        started.current = true;
        request.abandon(
          input.attachmentError ?? input.sendBlockedReason ?? undefined,
        );
        return;
      }
    }
    if (input.sendBlockedReason) return;
    started.current = true;
    if (input.input !== request.prompt) {
      request.abandon();
      return;
    }
    request.run(input.handleSend);
  }, [connection, filesRead, input, request, session]);

  return null;
}
