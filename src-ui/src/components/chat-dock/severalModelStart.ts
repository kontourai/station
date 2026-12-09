import type { WorkspaceIsolationMode } from '@kontourai/station-contracts/workspace-isolation';
import type { useSendMessage } from '../../hooks/useActiveChatSessionMessaging';
import type { SeveralModelStart } from '../modals/NewChatModal';

export async function runSeveralModelStart(
  starts: SeveralModelStart[],
  {
    canStart,
    open,
    send,
    onStopped,
    onPartial,
  }: {
    canStart: () => boolean;
    open: (
      args: SeveralModelStart['args'],
      first: boolean,
    ) => string | undefined;
    send: ReturnType<typeof useSendMessage>;
    onStopped: (firstChat: string, message: string) => void;
    onPartial: (message: string) => void;
  },
) {
  let firstChat: string | undefined;
  let started = 0;
  const refused: string[] = [];
  const unconfirmed: string[] = [];
  const stop = (remaining: SeveralModelStart[], reason: string) => {
    if (!firstChat) return;
    onStopped(
      firstChat,
      `${remaining.map(({ label }) => label).join(', ')} did not start. ${reason}`,
    );
  };

  for (const [index, { args, label }] of starts.entries()) {
    if (!canStart()) {
      if (!firstChat) throw new Error('The chat could not be opened.');
      stop(starts.slice(index), 'The preview or Station connection changed.');
      break;
    }
    const first = index === 0;
    const sessionId = open(args, first);
    if (!sessionId) {
      if (first) throw new Error('The chat could not be opened.');
      stop(starts.slice(index), 'Station could not open the next chat.');
      break;
    }
    firstChat ??= sessionId;
    const [agent, , , message, , , , , , , , , , , , , , ambientContext] = args;
    const admission: {
      status?: 'accepted' | 'not-invoked' | 'indeterminate';
      workspaceMode?: WorkspaceIsolationMode;
    } = {};
    await send(
      sessionId,
      agent.slug,
      undefined,
      message ?? '',
      undefined,
      ambientContext,
      undefined,
      {
        onAdmission: (status) => {
          admission.status = status;
        },
        onAccepted: (receipt) => {
          const workspace = receipt.resolution?.workspace;
          if (workspace?.kind === 'project') {
            admission.workspaceMode = workspace.workspaceIsolation?.mode;
          }
        },
      },
    ).catch(async (error) => {
      const { readForeground } = await import('../../lib/outboundQueue');
      if (!readForeground(error)) throw error;
      admission.status = 'indeterminate';
    });
    if (
      first &&
      (admission.status !== 'accepted' ||
        admission.workspaceMode !== 'worktree')
    ) {
      stop(
        starts.slice(1),
        admission.workspaceMode === 'shared'
          ? 'This Project shares one folder.'
          : admission.status === 'not-invoked'
            ? 'Station refused the first chat.'
            : 'Station could not confirm the first worktree.',
      );
      break;
    }
    if (admission.status === 'accepted') started += 1;
    else if (admission.status === 'indeterminate') unconfirmed.push(label);
    else refused.push(label);
  }

  if (refused.length || unconfirmed.length) {
    const notices = [`Started ${started} of ${starts.length} chats.`];
    if (refused.length)
      notices.push(
        `${refused.join(', ')} did not start. The drafts keep your message.`,
      );
    if (unconfirmed.length)
      notices.push(`Still checking ${unconfirmed.join(', ')}.`);
    onPartial(notices.join(' '));
  }
}
