import { useRef, useState } from 'react';
import {
  type ApprovalMode,
  approvalModeChipLabel,
} from '../../utils/approvalMode';
import type {
  SeveralModelStart,
  StartAnother,
} from '../chat-start/startChatSelection';

export function useStartAnother({
  prompt,
  approvalPick,
  inheritedMode,
  isDraftCurrent,
  unlockDraft,
  updateFeedback,
  resetApproval,
  clearDraft,
  focusDraft,
}: {
  prompt: string;
  approvalPick?: ApprovalMode;
  inheritedMode: (agentSlug: string) => ApprovalMode;
  isDraftCurrent: () => boolean;
  unlockDraft: () => void;
  updateFeedback: (text: string | null) => void;
  resetApproval: (reason: 'accepted' | 'refused') => void;
  clearDraft: () => void;
  focusDraft: () => void;
}) {
  const request = useRef<object>(null);
  const currentPrompt = useRef(prompt);
  currentPrompt.current = prompt;
  const currentInheritedMode = useRef(inheritedMode);
  currentInheritedMode.current = inheritedMode;
  const [unconfirmedPrompt, setUnconfirmedPrompt] = useState<string>();
  const [announcement, setAnnouncement] = useState<{
    sent: string;
    permissions?: string;
  }>();
  const [recovery, setRecovery] =
    useState<Parameters<StartAnother['onResult']>[1]>();

  function begin(
    starts: SeveralModelStart[],
    onAdmitted: (admitted: boolean) => void,
  ): StartAnother {
    const owner = {};
    request.current = owner;
    const isCurrent = () => request.current === owner && isDraftCurrent();
    return {
      isCurrent,
      onResult(outcome, feedback, visible = true) {
        if (!isCurrent()) return;
        const accepted = outcome === 'accepted';
        onAdmitted(accepted);
        unlockDraft();
        setUnconfirmedPrompt(outcome === 'unconfirmed' ? prompt : undefined);
        setRecovery(visible && !accepted ? feedback : undefined);
        if (!accepted) {
          if (feedback?.fullAccess) resetApproval('refused');
          updateFeedback(
            !visible || feedback?.fullAccess || outcome === 'unconfirmed'
              ? null
              : (feedback?.text ??
                  'The message was not sent. Your draft is kept.'),
          );
          return;
        }

        const sameDraft = currentPrompt.current === prompt;
        const reset =
          sameDraft &&
          (approvalPick === 'never' ||
            (approvalPick === 'auto' &&
              starts.some(({ selection }) => {
                const mode = currentInheritedMode.current(
                  selection.executionAgentId ?? selection.agent.slug,
                );
                return mode !== 'auto' && mode !== 'never';
              })));
        setAnnouncement(
          visible
            ? {
                sent: feedback?.chatTitle
                  ? `Sent. ${feedback.chatTitle}`
                  : 'Sent.',
                permissions:
                  reset && approvalPick
                    ? `${approvalModeChipLabel(approvalPick)} was not kept for the next chat.`
                    : undefined,
              }
            : undefined,
        );
        if (!sameDraft) return;
        clearDraft();
        if (reset) resetApproval('accepted');
        if (visible)
          requestAnimationFrame(() => {
            if (isCurrent()) focusDraft();
          });
      },
    };
  }

  return {
    begin,
    resetFeedback: () => {
      request.current = null;
      setAnnouncement(undefined);
      setRecovery(undefined);
    },
    announcement,
    recovery,
    unconfirmedPrompt,
  };
}
