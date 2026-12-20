import { CHAT_ATTACHMENT_MAX_COUNT } from '@kontourai/station-contracts/chat-attachment';
import type { ApiRequestScope } from '@kontourai/station-sdk/client';

import { activeChatsStore } from '../contexts/active-chats-store';
import { conversationOpenPhase } from '../contexts/conversation-open-policy';

export type FileIntakeScope = ApiRequestScope & { isCurrent: () => boolean };
export interface FileIntakeResult {
  added: number;
  errors: string[];
  usedTextAlternative?: true;
}
/** An artifact owner can keep its description in the draft for image-only engines. */
interface FileIntakeTextAlternative {
  files: File[];
  text: string;
}
export interface FileIntakeOperation {
  requestScope: FileIntakeScope;
  /** After commit, closing the artifact editor must not cancel its saved files. */
  stagingScope?: FileIntakeScope;
  signal: AbortSignal;
  isCurrent?: () => boolean;
  allOrNothing?: boolean;
  textAlternative?: FileIntakeTextAlternative;
  /** Committed atomically with the images by the receiving composer. */
  draftText?: string;
}
type Receiver = {
  apiBase: string;
  sessionId: string;
  receive: (
    files: File[],
    operation: FileIntakeOperation,
  ) => Promise<FileIntakeResult>;
};
type Pending = {
  scope: FileIntakeScope;
  stagingScope?: FileIntakeScope;
  sessionId: string;
  files: File[];
  allOrNothing: boolean;
  draftText?: string;
  textAlternative?: FileIntakeTextAlternative;
  controller: AbortController;
  claimed?: Receiver;
  timer: ReturnType<typeof setTimeout>;
  resolve: (result: FileIntakeResult) => void;
  reject: (error: Error) => void;
};

/** UI handoff deadline, not an upload deadline: staging owns uploads after intake. */
export const FILE_INTAKE_HANDOFF_MS = 30_000;
const receivers = new Set<Receiver>();
const pending = new Set<Pending>();
const busy = new Set<string>();
const key = (apiBase: string, sessionId: string) =>
  JSON.stringify([apiBase, sessionId]);

function settle(request: Pending, result?: FileIntakeResult, error?: Error) {
  if (!pending.delete(request)) return;
  clearTimeout(request.timer);
  if (request.claimed)
    busy.delete(key(request.scope.apiBase, request.sessionId));
  if (error) {
    request.controller.abort(error);
    request.reject(error);
  } else request.resolve(result!);
  drain();
}
function drain() {
  for (const request of [...pending]) {
    if (request.claimed) continue;
    if (!request.scope.isCurrent()) {
      settle(
        request,
        undefined,
        new Error('The original Station is no longer selected.'),
      );
      continue;
    }
    const address = key(request.scope.apiBase, request.sessionId);
    if (busy.has(address)) continue;
    const receiver = [...receivers].find(
      (value) =>
        value.apiBase === request.scope.apiBase &&
        value.sessionId === request.sessionId,
    );
    if (!receiver) continue;
    request.claimed = receiver;
    busy.add(address);
    void Promise.resolve()
      .then(() =>
        receiver.receive(request.files, {
          requestScope: request.scope,
          stagingScope: request.stagingScope,
          signal: request.controller.signal,
          allOrNothing: request.allOrNothing,
          draftText: request.draftText,
          textAlternative: request.textAlternative,
        }),
      )
      .then(
        (result) => {
          if (!request.scope.isCurrent())
            settle(
              request,
              undefined,
              new Error(
                'Station access changed before the files were attached.',
              ),
            );
          else if (!result.added)
            settle(
              request,
              undefined,
              new Error(
                result.errors[0] ?? 'No files could be attached to this chat.',
              ),
            );
          else settle(request, result);
        },
        (error) =>
          settle(
            request,
            undefined,
            error instanceof Error
              ? error
              : new Error('Files could not be attached.'),
          ),
      );
  }
}

/** Exactly one visible composer consumes a drop, even when several panes show it. */
export function registerConversationFileReceiver(
  receiver: Receiver,
): () => void {
  receivers.add(receiver);
  drain();
  return () => {
    receivers.delete(receiver);
    for (const request of [...pending])
      if (request.claimed === receiver)
        settle(
          request,
          undefined,
          new Error(
            'The target chat closed or changed before accepting the files.',
          ),
        );
  };
}
export function requestConversationFileIntake(
  scope: FileIntakeScope,
  sessionId: string,
  files: File[],
  activate: () => void,
  options: {
    allOrNothing?: boolean;
    draftText?: string;
    textAlternative?: FileIntakeTextAlternative;
    stagingScope?: FileIntakeScope;
  } = {},
): Promise<FileIntakeResult> {
  if (!scope.isCurrent())
    return Promise.reject(
      new Error('Reconnect to this Station before attaching files.'),
    );
  if (!sessionId || !files.length || files.length > CHAT_ATTACHMENT_MAX_COUNT)
    return Promise.reject(
      new Error(`Choose between one and ${CHAT_ATTACHMENT_MAX_COUNT} files.`),
    );
  const alternative = options.textAlternative;
  const images = files.filter((file) => file.type.startsWith('image/'));
  if (
    alternative &&
    (!alternative.text.trim() ||
      !alternative.files.length ||
      alternative.files.length !== images.length ||
      !alternative.files.every((file, index) => file === images[index]))
  )
    return Promise.reject(new Error('The artifact alternative is incomplete.'));
  if (
    options.stagingScope &&
    (options.stagingScope.apiBase !== scope.apiBase ||
      options.stagingScope.authorityKey !== scope.authorityKey ||
      !options.stagingScope.isCurrent())
  )
    return Promise.reject(
      new Error('Station access changed before file intake.'),
    );
  if (pending.size >= 8)
    return Promise.reject(
      new Error('Finish the pending file drops before adding more.'),
    );
  return new Promise((resolve, reject) => {
    const request: Pending = {
      scope,
      stagingScope: options.stagingScope,
      sessionId,
      files: [...files],
      allOrNothing:
        options.allOrNothing === true ||
        alternative !== undefined ||
        options.draftText !== undefined,
      draftText: options.draftText,
      textAlternative: alternative,
      controller: new AbortController(),
      resolve,
      reject,
      timer: setTimeout(
        () =>
          settle(
            request,
            undefined,
            new Error(
              'The target chat did not become ready to accept files. Open it and try again.',
            ),
          ),
        FILE_INTAKE_HANDOFF_MS,
      ),
    };
    pending.add(request);
    try {
      activate();
      drain();
    } catch (error) {
      settle(
        request,
        undefined,
        error instanceof Error
          ? error
          : new Error('The target chat could not be opened.'),
      );
    }
  });
}

interface ComposerOwner {
  apiBase: string;
  sessionId: string | null;
  isChatVisible: boolean;
  attachmentCapabilities: { images: boolean; files: boolean };
}

/** A visible chat, rather than the artifact sender, chooses its supported representation. */
export function registerChatFileReceiver(
  apiBase: string,
  sessionId: string,
  owner: { current: ComposerOwner },
  select: Receiver['receive'],
) {
  return registerConversationFileReceiver({
    apiBase,
    sessionId,
    receive: async (files, operation) => {
      const target = activeChatsStore.getSnapshot()[sessionId];
      const capabilities = owner.current.attachmentCapabilities;
      const alternative =
        capabilities.images && !capabilities.files
          ? operation.textAlternative
          : undefined;
      if (
        !target ||
        conversationOpenPhase(target) !== 'writable' ||
        !operation.requestScope.isCurrent()
      )
        throw new Error('This chat cannot currently accept attachments.');
      const result = await select(alternative?.files ?? files, {
        ...operation,
        draftText: alternative?.text ?? operation.draftText,
        isCurrent: () =>
          operation.requestScope.isCurrent() &&
          owner.current.apiBase === apiBase &&
          owner.current.sessionId === sessionId &&
          owner.current.isChatVisible &&
          owner.current.attachmentCapabilities.images === capabilities.images &&
          owner.current.attachmentCapabilities.files === capabilities.files &&
          Boolean(activeChatsStore.getSnapshot()[sessionId]) &&
          conversationOpenPhase(activeChatsStore.getSnapshot()[sessionId]!) ===
            'writable',
      });
      return alternative &&
        !result.errors.length &&
        result.added === alternative.files.length
        ? { ...result, usedTextAlternative: true }
        : result;
    },
  });
}
