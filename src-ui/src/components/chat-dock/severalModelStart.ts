import type { WorkspaceIsolationMode } from '@kontourai/station-contracts/workspace-isolation';
import { DEFAULT_CLIENT_REQUEST_TIMEOUT_MS } from '@kontourai/station-sdk/client';
import { activeChatsStore } from '../../contexts/active-chats-store';
import type { useSendMessage } from '../../hooks/useActiveChatSessionMessaging';
import {
  type FirstStartOutcome,
  MAX_START_MODELS,
  type SeveralModelStart,
  type StartChatSelection,
} from '../chat-start/startChatSelection';

type AdmissionObservers = Pick<
  NonNullable<Parameters<ReturnType<typeof useSendMessage>>[7]>,
  'onAdmission' | 'onAccepted' | 'onStationRefusal'
> & { onSending: () => void };

type StartAdmission = {
  status?: 'accepted' | 'not-invoked' | 'indeterminate';
  receipt?: boolean;
  sending?: boolean;
  stationRefused?: { error: unknown };
  error?: unknown;
  workspaceMode?: WorkspaceIsolationMode;
};

function classifyStart(
  admission: StartAdmission,
  admitted: boolean,
): FirstStartOutcome {
  if (admission.stationRefused) return 'refused';
  if (admission.receipt || (admitted && admission.status === 'accepted'))
    return 'accepted';
  if (admission.status === 'not-invoked') return 'not-sent';
  return admission.sending || admission.status === 'indeterminate'
    ? 'unconfirmed'
    : 'not-sent';
}

type StartResult = { message: string; started: boolean; warning?: boolean };

function unconfirmedStart(label: string): StartResult {
  return {
    message: `${label} was not confirmed. Open it to check.`,
    started: false,
  };
}

function lateStartResult(
  admission: StartAdmission,
  admitted: boolean,
  label: string,
): StartResult {
  const outcome = classifyStart(admission, admitted);
  if (outcome === 'refused' || outcome === 'not-sent')
    return { message: `${label} did not start.`, started: false };
  if (outcome === 'unconfirmed') return unconfirmedStart(label);
  const message =
    admission.workspaceMode === 'shared'
      ? `${label} started in the shared Project folder. Review it before other chats edit.`
      : admission.workspaceMode === 'worktree'
        ? `${label} started in its own separate copy.`
        : `${label} started. Station could not confirm its folder.`;
  return {
    message,
    started: true,
    warning: admission.workspaceMode === 'shared',
  };
}

type OpenedStart = {
  sessionId: string;
  agentSlug: string;
  initialMessage?: string;
  ambientContext?: string;
  initialFiles?: File[];
};

function waitForStart(
  send: Promise<boolean>,
  signal: AbortSignal,
): Promise<'accepted' | 'settled' | 'stopped' | 'timed-out'> {
  return new Promise((resolve, reject) => {
    const finish = (
      outcome: 'accepted' | 'settled' | 'stopped' | 'timed-out',
    ) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
      resolve(outcome);
    };
    const stop = () => finish('stopped');
    const timer = setTimeout(
      () => finish('timed-out'),
      DEFAULT_CLIENT_REQUEST_TIMEOUT_MS,
    );
    signal.addEventListener('abort', stop, { once: true });
    send.then(
      (admitted) => finish(admitted ? 'accepted' : 'settled'),
      (error) => {
        clearTimeout(timer);
        signal.removeEventListener('abort', stop);
        reject(error);
      },
    );
    if (signal.aborted) stop();
  });
}

export async function runSeveralModelStart(
  starts: SeveralModelStart[],
  {
    canStart,
    open,
    send,
    onStopped,
    onSummary,
    onLateResult,
    onFirstResult,
    lifetime,
  }: {
    canStart: () => boolean;
    open: (
      selection: StartChatSelection,
      first: boolean,
    ) => OpenedStart | undefined;
    send: (
      chat: OpenedStart,
      first: boolean,
      options: AdmissionObservers,
      signal: AbortSignal,
    ) => Promise<boolean>;
    onStopped: (firstChat: string, message: string) => void;
    onSummary: (message: string) => void;
    onLateResult: (
      firstChat: string,
      note: string,
      summary: string,
      resultChat: string,
      result: StartResult,
    ) => void;
    onFirstResult?: (
      sessionId: string,
      outcome: FirstStartOutcome,
      error?: unknown,
      reason?: string,
    ) => void;
    lifetime: AbortSignal;
  },
) {
  if (starts.length > MAX_START_MODELS)
    throw new Error('Choose up to four models.');
  const pending = new AbortController();
  const close = () => pending.abort();
  lifetime.addEventListener('abort', close, { once: true });
  if (lifetime.aborted) close();
  const opened: string[] = [];
  const unsubscribe = activeChatsStore.subscribe(() => {
    if (opened.some((id) => activeChatsStore.getSnapshot()[id]?.stopPending))
      pending.abort();
  });
  let started = 0;
  const refused: string[] = [];
  let checking: string | undefined;
  let skipped = '';
  let settledUnconfirmed:
    | { result: StartResult; sessionId: string }
    | undefined;
  const checkingNotice = () => (checking ? `Still checking ${checking}.` : '');
  const summary = (lateResult?: string) =>
    [
      `Started ${started} of ${starts.length} chats.`,
      refused.length &&
        `${refused.join(', ')} did not start. The drafts keep your message.`,
      checkingNotice(),
      skipped,
      lateResult,
    ]
      .filter(Boolean)
      .join(' ');
  const reportResult = (result: StartResult, sessionId: string) => {
    checking = undefined;
    if (result.started) started += 1;
    onLateResult(
      opened[0],
      [result.message, skipped].filter(Boolean).join(' '),
      summary(result.message),
      sessionId,
      result,
    );
  };
  const followLateReply = (
    sent: Promise<boolean>,
    admission: StartAdmission,
    label: string,
    sessionId: string,
    first: boolean,
  ) => {
    void sent
      .then(
        (admitted) => admitted,
        () => false,
      )
      .then((admitted) => {
        if (lifetime.aborted) return;
        const outcome = classifyStart(admission, admitted);
        if (first && outcome !== 'unconfirmed')
          onFirstResult?.(
            sessionId,
            outcome,
            admission.stationRefused?.error ?? admission.error,
          );
        reportResult(lateStartResult(admission, admitted, label), sessionId);
      });
  };
  const stop = (from: number, reason?: string) => {
    const remaining = starts.slice(from);
    skipped = [
      remaining.length &&
        `${remaining.map(({ label }) => label).join(', ')} did not start.`,
      reason,
    ]
      .filter(Boolean)
      .join(' ');
    if (opened[0] && (remaining.length || checking || settledUnconfirmed))
      onStopped(
        opened[0],
        [settledUnconfirmed?.result.message, checkingNotice(), skipped]
          .filter(Boolean)
          .join(' '),
      );
  };
  const stopUnconfirmed = (index: number, sessionId: string) => {
    settledUnconfirmed = {
      result: unconfirmedStart(starts[index].label),
      sessionId,
    };
    stop(index + 1);
  };

  try {
    for (const [index, start] of starts.entries()) {
      if (!canStart() || lifetime.aborted) {
        if (!opened.length) throw new Error('The Station connection changed.');
        stop(index, 'The preview or Station connection changed.');
        break;
      }
      const first = index === 0;
      let chat: OpenedStart | undefined;
      try {
        chat = open(start.selection, first);
      } catch (error) {
        if (first) throw error;
        stop(index, 'Station could not open the next chat.');
        break;
      }
      if (!chat) {
        if (first) throw new Error('Station could not open the chat.');
        stop(index, 'Station could not open the next chat.');
        break;
      }
      opened.push(chat.sessionId);
      const admission: StartAdmission = {};
      let sent: Promise<boolean> | undefined;
      let outcome: Awaited<ReturnType<typeof waitForStart>>;
      try {
        sent = send(
          chat,
          first,
          {
            onSending: () => {
              admission.sending = true;
            },
            onStationRefusal: (error) => {
              admission.stationRefused = { error };
            },
            onAdmission: (status, error) => {
              admission.status = status;
              admission.error = error;
            },
            onAccepted: (receipt) => {
              admission.receipt = true;
              const workspace = receipt.resolution?.workspace;
              if (workspace?.kind === 'project')
                admission.workspaceMode = workspace.workspaceIsolation?.mode;
            },
          },
          pending.signal,
        );
        outcome = await waitForStart(sent, pending.signal);
      } catch (error) {
        const foreground = await import('../../lib/outboundQueue')
          .then(({ readForeground }) => readForeground(error))
          .catch(() => undefined);
        if (!foreground) {
          const result = classifyStart(admission, false);
          if (first)
            onFirstResult?.(
              chat.sessionId,
              result,
              admission.stationRefused?.error ?? admission.error ?? error,
            );
          if (result === 'accepted') started += 1;
          else if (result === 'refused' || result === 'not-sent')
            refused.push(start.label);
          else {
            stopUnconfirmed(index, chat.sessionId);
            break;
          }
          stop(index + 1, 'Station could not finish the start.');
          break;
        }
        outcome = 'settled';
        admission.status = 'indeterminate';
      }
      // The form's admission callback also reports that the outbox kept a
      // message. Only a successful send or a receipt proves acceptance.
      const result = classifyStart(admission, outcome === 'accepted');
      const accepted = result === 'accepted';
      const status = admission.stationRefused
        ? 'not-invoked'
        : !accepted && admission.status === 'accepted'
          ? undefined
          : admission.status;
      if (first)
        onFirstResult?.(
          chat.sessionId,
          result,
          admission.stationRefused?.error ?? admission.error,
          result === 'not-sent' && outcome === 'timed-out'
            ? 'The start timed out before the message was sent.'
            : undefined,
        );
      if (accepted) started += 1;
      const stopped = outcome === 'stopped' || pending.signal.aborted;
      if (stopped || outcome === 'timed-out') {
        if (first && !admission.sending) {
          stop(index + 1, 'The first chat was not sent.');
          break;
        }
        if (!accepted) {
          if (status === 'not-invoked') refused.push(start.label);
          else {
            checking = start.label;
            if (sent)
              followLateReply(
                sent,
                admission,
                start.label,
                chat.sessionId,
                first,
              );
          }
        }
        const reason = lifetime.aborted
          ? 'The chat pane closed.'
          : stopped
            ? 'A chat was stopped.'
            : accepted
              ? 'Station did not finish the start in time.'
              : 'Station did not answer in time.';
        stop(index + 1, reason);
        break;
      }
      if (accepted) {
        if (starts.length === 1 || admission.workspaceMode === 'worktree')
          continue;
        stop(
          index + 1,
          admission.workspaceMode === 'shared'
            ? 'This Project shares one folder.'
            : `Station could not confirm ${start.label}’s folder.`,
        );
        break;
      }
      if (status === 'not-invoked') {
        if (!first && outcome === 'settled') {
          refused.push(start.label);
          continue;
        }
        stop(
          index + 1,
          admission.stationRefused
            ? 'Station refused the first chat.'
            : 'The first chat was not sent.',
        );
        break;
      }

      stopUnconfirmed(index, chat.sessionId);
      break;
    }
  } finally {
    pending.abort();
    lifetime.removeEventListener('abort', close);
    unsubscribe();
  }

  onSummary(summary(settledUnconfirmed?.result.message));
  if (settledUnconfirmed)
    reportResult(settledUnconfirmed.result, settledUnconfirmed.sessionId);
}
