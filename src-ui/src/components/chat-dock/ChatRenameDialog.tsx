import { useRenameConversationMutation } from '@kontourai/station-sdk';
import { useRef, useState } from 'react';
import { describeStationFailure } from '../../utils/stationFailure';
import { Button } from '../Button';
import { Dialog } from '../Dialog';
import { ErrorState } from '../state';

export function ChatRenameDialog({
  conversationId,
  agentSlug,
  title,
  returnFocusTarget,
  onRename,
  onClose,
}: {
  conversationId: string;
  agentSlug: string;
  title: string;
  returnFocusTarget: HTMLElement;
  onRename: (title: string) => void;
  onClose: () => void;
}) {
  const [name, setName] = useState(title);
  const input = useRef<HTMLInputElement>(null);
  const rename = useRenameConversationMutation();
  const formId = 'rename-visible-chat';
  return (
    <Dialog
      size="sm"
      title="Rename chat"
      closeLabel="Close rename chat"
      initialFocusRef={input}
      returnFocusTarget={returnFocusTarget}
      onClose={onClose}
      footer={
        <Button
          type="submit"
          form={formId}
          disabled={!name.trim() || name.trim() === title || rename.isPending}
        >
          Save
        </Button>
      }
    >
      <form
        id={formId}
        className="content-stack"
        onSubmit={(event) => {
          event.preventDefault();
          const next = name.trim();
          if (!next || next === title || rename.isPending) return;
          rename.mutate(
            { conversationId, agentSlug, title: next },
            {
              onSuccess: () => {
                onRename(next);
                onClose();
              },
            },
          );
        }}
      >
        <label className="content-stack">
          Chat name
          <input
            ref={input}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        {rename.isError && (
          <ErrorState
            variant="compact"
            title="Could not rename chat"
            description={describeStationFailure(rename.error).body}
          />
        )}
      </form>
    </Dialog>
  );
}
