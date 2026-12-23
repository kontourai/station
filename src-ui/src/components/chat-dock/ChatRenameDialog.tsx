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
  named,
  returnFocusTarget,
  onRename,
  onClose,
}: {
  conversationId: string;
  agentSlug: string;
  title: string;
  /** A person gave this name: emptying it brings the automatic title back. */
  named: boolean;
  returnFocusTarget: HTMLElement;
  onRename: (title: string) => void;
  onClose: () => void;
}) {
  const [name, setName] = useState(title);
  const input = useRef<HTMLInputElement>(null);
  const rename = useRenameConversationMutation();
  const formId = 'rename-visible-chat';
  const next = name.trim();
  const saveable = (next !== '' || named) && next !== title;
  return (
    <Dialog
      size="sm"
      title="Rename chat"
      closeLabel="Close rename chat"
      initialFocusRef={input}
      initialFocusPolicy="desktop"
      returnFocusTarget={returnFocusTarget}
      onClose={onClose}
      footer={
        <Button
          type="submit"
          form={formId}
          disabled={!saveable || rename.isPending}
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
          if (!saveable || rename.isPending) return;
          rename.mutate(
            { conversationId, agentSlug, title: next },
            {
              onSuccess: (renamed) => {
                onRename(renamed?.title ?? next);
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
            className="editor-input"
            value={name}
            placeholder={named ? 'Automatic title' : undefined}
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
