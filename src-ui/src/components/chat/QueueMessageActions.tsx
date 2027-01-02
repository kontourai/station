import { useEffect, useState } from 'react';
import { ActionRow, type OverflowAction } from '../ActionRow';
import { Button } from '../Button';
import { AttachedNotice } from '../state/AttachedNotice';

interface MessageAction {
  label: string;
  run: () => void;
}

interface QueueMessageActionsProps {
  busy?: boolean;
  signIn?: () => void;
  sendAgain?: () => void;
  continueChat?: () => void;
  edit?: () => boolean;
  openEngines?: () => void;
  remove?: () => void;
  draftBusy: boolean;
  error?: string;
}

export function QueueMessageActions({
  busy,
  signIn,
  sendAgain,
  continueChat,
  edit,
  openEngines,
  remove,
  draftBusy,
  error,
}: QueueMessageActionsProps) {
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!draftBusy) setAttempt(0);
  }, [draftBusy]);
  const actions: MessageAction[] = [];
  if (signIn) actions.push({ label: 'Sign in', run: signIn });
  if (sendAgain) actions.push({ label: 'Send now', run: sendAgain });
  if (continueChat)
    actions.push({ label: 'Continue in a new chat', run: continueChat });
  const editMessage =
    edit &&
    (() => {
      if (!edit()) setAttempt((count) => count + 1);
    });
  // In the menu, unless it is the only way out.
  const editIsAll = editMessage && !actions.length;
  if (editIsAll) actions.push({ label: 'Edit', run: editMessage });
  const [primary, secondary, ...remaining] = actions;
  const overflow: OverflowAction[] = remaining.map(({ label, run }) => ({
    key: label,
    label,
    onSelect: run,
  }));
  if (editMessage && !editIsAll)
    overflow.push({ key: 'edit', label: 'Edit', onSelect: editMessage });
  if (openEngines)
    overflow.push({ key: 'engines', label: 'Engines', onSelect: openEngines });
  if (remove && secondary)
    overflow.push({
      key: 'discard',
      label: 'Discard',
      onSelect: remove,
      tone: 'danger',
    });

  function button(
    action: MessageAction | undefined,
    variant: 'primary' | 'secondary' | 'ghost',
  ) {
    return (
      action && (
        <Button type="button" variant={variant} onClick={action.run}>
          {action.label}
        </Button>
      )
    );
  }
  return (
    <div className="queued-message__recovery" inert={busy}>
      <AttachedNotice
        place="over"
        side="top"
        notice={
          attempt && draftBusy
            ? {
                tone: 'warning',
                text: 'Your message box already has text. Send or clear it, then edit this one.',
                attempt,
              }
            : error
              ? { tone: 'danger', text: error }
              : null
        }
      />
      <ActionRow
        className="queued-message__actions"
        label="Message actions"
        primaryFirst
        primary={button(primary, 'primary')}
        secondary={
          secondary
            ? button(secondary, 'secondary')
            : button(remove && { label: 'Discard', run: remove }, 'ghost')
        }
        overflowLabel="More message actions"
        overflow={overflow}
      />
    </div>
  );
}
