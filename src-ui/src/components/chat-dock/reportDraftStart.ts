import {
  conversationAccessFor,
  type StationConnection,
} from '../../connections/station-connection';
import { activeChatsStore } from '../../contexts/active-chats-store';
import type { ToastOptions } from '../../contexts/ToastContext';
import { conversationTitle } from '../../lib/conversation-title';
import {
  fullAccessRefusalNotice,
  isFullAccessRefusal,
} from '../../utils/approvalMode';
import { chatErrorHintFor } from '../../utils/chatErrorTranslation';
import { describeStationFailure } from '../../utils/stationFailure';
import type {
  FirstStartOutcome,
  StartAnother,
} from '../chat-start/startChatSelection';
import { watchStartDelivery } from './BackgroundDraftStart';
import type { runSeveralModelStart } from './severalModelStart';

type SequenceReports = Pick<
  Parameters<typeof runSeveralModelStart>[1],
  'onStopped' | 'onSummary' | 'onLateResult'
>;

export function reportDraftStart({
  another,
  draftText,
  count,
  lifetime,
  settleText,
  isCurrent,
  draftOpen,
  paneOpen,
  releaseSender,
  focusChat,
  getConnection,
  requestAuth,
  showToast,
  upsertToast,
}: {
  another?: StartAnother;
  draftText: string;
  count: number;
  lifetime: AbortSignal;
  settleText?: (outcome: 'in-chat' | 'unconfirmed' | 'keep-current') => void;
  isCurrent: () => boolean;
  draftOpen: () => boolean;
  paneOpen: () => boolean;
  releaseSender: () => void;
  focusChat: (sessionId: string) => void;
  getConnection: () => StationConnection | undefined;
  requestAuth?: () => void;
  showToast: (message: string, options: { tone: 'info' }) => string;
  upsertToast: (options: ToastOptions) => string;
}) {
  let firstFinished = false;
  let firstSettled = false;
  let sentPrompt: string | undefined;
  let firstTurnId: string | undefined;
  let localRefusal: string | undefined;
  let preserveChat = false;
  let stopWatching: (() => void) | undefined;
  let noteId: string | undefined;
  let toastId: string | undefined;
  let firstNotice: ToastOptions | undefined;
  const reportSingle = Boolean(another && count === 1);
  const ownsDraft = () => Boolean(another?.isCurrent() && draftOpen());
  const openChatAction = (sessionId: string) => ({
    label: 'Open chat',
    opensDestination: true,
    onClick: () => {
      if (isCurrent() && activeChatsStore.getSnapshot()[sessionId])
        focusChat(sessionId);
    },
  });
  const showFirstNotice = (notice: ToastOptions) => {
    firstNotice = notice;
    if (count === 1 || toastId)
      toastId = upsertToast({ ...notice, id: toastId });
  };

  const finish = (
    settlement: Parameters<NonNullable<typeof settleText>>[0],
  ) => {
    stopWatching?.();
    stopWatching = undefined;
    firstFinished = true;
    releaseSender();
    settleText?.(settlement);
  };

  const firstResult = (
    sessionId: string,
    outcome: FirstStartOutcome,
    error?: unknown,
    localReason?: string,
  ) => {
    if (!another || firstSettled) return;
    const current = ownsDraft();
    const visible = current && paneOpen();
    const reply = (
      result: Parameters<StartAnother['onResult']>[0],
      feedback: NonNullable<Parameters<StartAnother['onResult']>[1]>,
    ) => {
      if (current) another.onResult(result, feedback, visible);
    };
    const openChat = openChatAction(sessionId);
    if (!isCurrent()) {
      firstSettled = true;
      finish('keep-current');
      const text = firstTurnId
        ? 'The Station connection changed. Check your chats.'
        : 'Not sent. The Station connection changed.';
      reply('not-sent', { text });
      if (!visible) showFirstNotice({ message: text, tone: 'warning' });
      return;
    }

    if (outcome !== 'unconfirmed') firstSettled = true;
    if (outcome === 'accepted') {
      finish('in-chat');
      const title = conversationTitle({
        sessionId,
        title: activeChatsStore.getSnapshot()[sessionId]?.title,
        firstRequest: draftText,
      });
      reply(outcome, { text: 'Sent.', chatTitle: title });
      if (!visible)
        showFirstNotice({
          sessionId,
          startsChat: true,
          message: `Started “${title}”`,
          actions: [openChat],
        });
      return;
    }
    if (outcome === 'unconfirmed') {
      const watch = firstTurnId && !lifetime.aborted;
      finish(watch ? 'unconfirmed' : 'keep-current');
      const text = 'Check the chat before sending again.';
      reply(watch ? outcome : 'released', { text, action: openChat });
      if (watch && firstTurnId)
        stopWatching = watchStartDelivery(
          sessionId,
          firstTurnId,
          lifetime,
          isCurrent,
          (result) => {
            if (result) {
              firstResult(
                sessionId,
                result,
                undefined,
                result === 'not-sent'
                  ? 'Station did not receive this message.'
                  : undefined,
              );
            } else {
              finish('keep-current');
              if (ownsDraft())
                another.onResult('released', { text }, paneOpen());
            }
          },
        );
      if (!visible)
        showFirstNotice({
          sessionId,
          message: 'Start is unconfirmed. Open the chat to check your message.',
          tone: 'warning',
          actions: [openChat],
        });
      return;
    }

    const chat = activeChatsStore.getSnapshot()[sessionId];
    const input = chat?.input ?? '';
    const newerDraft =
      input !== '' && input !== draftText && input !== sentPrompt;
    if (newerDraft)
      activeChatsStore.addEphemeralMessage(sessionId, {
        role: 'system',
        endsWhen: 'next-send',
        content: `Original message (not sent):\n\n${draftText}`,
      });
    const fullAccess = isFullAccessRefusal(error)
      ? fullAccessRefusalNotice(error, 'message-not-sent')
      : undefined;
    const connection = getConnection();
    const failure =
      error && !fullAccess
        ? describeStationFailure(error, connection)
        : undefined;
    const reason = fullAccess
      ? 'Full access was refused.'
      : (localReason ??
        failure?.body ??
        localRefusal ??
        'The message was not sent.');
    const hint =
      failure &&
      chatErrorHintFor(failure, conversationAccessFor(chat, connection));
    const signIn =
      requestAuth &&
      error instanceof Error &&
      'status' in error &&
      error.status === 401
        ? { label: 'Sign in', onClick: () => requestAuth() }
        : undefined;

    if (current) {
      finish('keep-current');
      if (!newerDraft && !preserveChat) activeChatsStore.removeChat(sessionId);
      const kept = newerDraft
        ? 'Your original text is in the chat notice.'
        : 'Your new chat draft is kept.';
      reply(outcome, {
        text: [reason, hint, kept].filter(Boolean).join(' '),
        fullAccess,
        action: signIn ?? (newerDraft ? openChat : undefined),
      });
      if (!visible)
        showFirstNotice({
          message: `${reason} ${kept}`,
          tone: 'warning',
          actions: signIn ? [signIn] : newerDraft ? [openChat] : undefined,
        });
    } else {
      finish('in-chat');
      if (!chat) {
        showFirstNotice({ message: reason, tone: 'warning' });
        return;
      }
      if (!newerDraft) {
        activeChatsStore.updateChat(sessionId, { input: draftText });
      }
      const kept = newerDraft
        ? 'Your original text is in the chat notice.'
        : 'Your text is in the chat draft.';
      showFirstNotice({
        sessionId,
        message: `${reason} ${kept}`,
        tone: 'warning',
        actions: [openChat],
      });
    }
  };

  const sequence: SequenceReports = {
    onStopped: (sessionId, message) => {
      if (!isCurrent() || reportSingle) return;
      activeChatsStore.addEphemeralMessage(sessionId, {
        role: 'system',
        endsWhen: 'next-send',
        content: message,
      });
      noteId = activeChatsStore
        .getSnapshot()
        [sessionId]?.ephemeralMessages?.at(-1)?.id;
    },
    onSummary: (message) => {
      if (reportSingle) return;
      toastId =
        firstNotice && isCurrent()
          ? upsertToast({
              ...firstNotice,
              message: `${message} ${firstNotice.message}`,
            })
          : showToast(
              isCurrent()
                ? message
                : 'The Station connection changed. Check your chats.',
              { tone: 'info' },
            );
    },
    onLateResult: (firstChat, note, summary, resultChat, result) => {
      if (!isCurrent() || reportSingle) return;
      const open = openChatAction(resultChat);
      const notices =
        activeChatsStore.getSnapshot()[firstChat]?.ephemeralMessages;
      if (notices?.some(({ id }) => id === noteId))
        activeChatsStore.updateChat(firstChat, {
          ephemeralMessages: notices.map((message) =>
            message.id === noteId
              ? {
                  ...message,
                  content: note,
                  action: { label: open.label, handler: open.onClick },
                }
              : message,
          ),
        });
      upsertToast({
        id: toastId,
        sessionId: resultChat,
        message: summary,
        tone: result.warning ? 'warning' : 'info',
        actions: [open],
      });
    },
  };

  return {
    ...sequence,
    onFirstResult: another ? firstResult : undefined,
    get firstFinished() {
      return firstFinished;
    },
    setPrompt: (prompt: string | undefined) => {
      sentPrompt = prompt;
    },
    setTurn: (id: string) => {
      firstTurnId = id;
    },
    setRefusal: (reason: string | undefined, keepChat = false) => {
      localRefusal = keepChat ? 'Not sent.' : reason;
      preserveChat = keepChat;
    },
    onFailure: (error: unknown) => {
      if (!another || firstFinished) throw error;
      finish('keep-current');
      const text = describeStationFailure(error, getConnection()).body;
      const current = ownsDraft();
      const visible = current && paneOpen();
      if (current) another.onResult('not-sent', { text }, visible);
      if (!visible) upsertToast({ message: text, tone: 'warning' });
    },
    finish: () => {
      if (!firstFinished) finish('keep-current');
    },
  };
}
