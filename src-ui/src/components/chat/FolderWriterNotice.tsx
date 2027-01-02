import type { WorkspaceWriter } from '@kontourai/station-contracts/orchestration';
import { useState } from 'react';
import { useUiLabels } from '../../i18n/UiMessages';
import { Dialog } from '../Dialog';
import '../InlineLink.css';
import { useNavigationActions } from '../../contexts/NavigationContext';
import { openChatsStore } from '../../contexts/open-chats-store';

function activity(
  writer: WorkspaceWriter,
  text: ReturnType<typeof useUiLabels>,
) {
  if (writer.kind !== 'anonymous') {
    if (writer.waitingFor === 'approval')
      return writer.yours
        ? text('is waiting for your yes in this folder.')
        : text('is waiting for approval in this folder.');
    if (writer.waitingFor === 'answer')
      return writer.yours
        ? text('is waiting for your answer in this folder.')
        : text('is waiting for an answer in this folder.');
  }
  return text('is also working in this folder.');
}

export function FolderWriterNotice({
  writers,
}: {
  writers: WorkspaceWriter[];
}) {
  const text = useUiLabels();
  const { navigate } = useNavigationActions();
  const [open, setOpen] = useState(false);
  const first =
    writers.find((writer) => writer.kind !== 'anonymous') ?? writers[0];
  if (!first) return null;
  function link(writer: WorkspaceWriter) {
    if (writer.kind === 'anonymous') return text('Somebody else');
    return (
      <button
        type="button"
        className="inline-link"
        onClick={() => {
          setOpen(false);
          if (writer.kind === 'task')
            navigate('/tasks/' + encodeURIComponent(writer.id));
          else void openChatsStore.openConversation(writer.id);
        }}
      >
        <bdi>{writer.name}</bdi>
      </button>
    );
  }
  return (
    <div className="chat-input__writers" role="status">
      <span>
        {link(first)}{' '}
        {writers.length > 1 ? (
          <>
            and{' '}
            <button
              type="button"
              className="inline-link"
              onClick={() => setOpen(true)}
            >
              {`${writers.length - 1} more`}
            </button>{' '}
            are working in this folder.
          </>
        ) : first.kind === 'anonymous' ? (
          'is working in this folder.'
        ) : (
          activity(first, text)
        )}
      </span>
      {open && writers.length > 1 && (
        <Dialog
          open
          title="Working in this folder"
          onClose={() => setOpen(false)}
        >
          {writers.map((writer) => (
            <p
              key={
                writer.kind === 'anonymous'
                  ? writer.kind
                  : writer.kind + ':' + writer.id
              }
            >
              {link(writer)}{' '}
              {writer.kind === 'anonymous'
                ? 'is working in this folder.'
                : activity(writer, text)}
            </p>
          ))}
        </Dialog>
      )}
    </div>
  );
}
