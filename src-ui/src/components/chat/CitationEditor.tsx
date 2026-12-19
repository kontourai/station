import { useId, useRef, useState } from 'react';
import { useCoarsePointer } from '../../hooks/useCoarsePointer';
import {
  type CitationSource,
  MAX_CITATION_COMMENT_CHARS,
  type SavedCitation,
  withCitationComment,
} from '../../utils/citations';
import { ActionRow } from '../ActionRow';
import { Button } from '../Button';
import { Dialog } from '../Dialog';
import { CitationExcerpt } from './CitationExcerpt';
import { useOpenCitationSource } from './citation-navigation';

const SOURCE_LABEL: Record<CitationSource, string> = {
  answer: 'From an answer',
  message: 'From a message',
  tool: 'From tool output',
};

/**
 * One citation in the draft: the cited words in context, an optional
 * comment for the agent, and a way back to where they came from. A bottom
 * sheet on a phone, a dialog elsewhere. Closing keeps a changed comment
 * unless it is too long to save.
 */
export function CitationEditor({
  citation,
  commentsEnabled,
  onSave,
  onRemove,
  onClose,
}: {
  citation: SavedCitation;
  commentsEnabled: boolean;
  onSave: (citation: SavedCitation) => void;
  onRemove: () => void;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState(citation.comment ?? '');
  const commentId = useId();
  const textarea = useRef<HTMLTextAreaElement>(null);
  const openSource = useOpenCitationSource();
  // A phone keyboard's return key is not a shortcut worth explaining.
  const coarse = useCoarsePointer();
  const tooLong = draft.trim().length > MAX_CITATION_COMMENT_CHARS;
  const changed = draft.trim() !== (citation.comment ?? '');
  const save = () => {
    if (tooLong) return false;
    if (changed) onSave(withCitationComment(citation, draft));
    return true;
  };
  // Closing keeps a changed comment; one too long to save is discarded,
  // so Escape and the close button always work.
  const close = () => {
    if (commentsEnabled && !tooLong) save();
    onClose();
  };
  const goToSource = () => {
    if (commentsEnabled && !save()) return;
    onClose();
    openSource({
      source: citation.source,
      sessionId: citation.sessionId,
      messageId: citation.messageId,
      ...(citation.turnId ? { turnId: citation.turnId } : {}),
      ...(citation.toolCallId ? { toolCallId: citation.toolCallId } : {}),
      selector: citation,
    });
  };
  return (
    <Dialog
      open
      title="Quote"
      subtitle={SOURCE_LABEL[citation.source]}
      closeLabel="Close quote"
      size="sm"
      onClose={close}
      initialFocusRef={commentsEnabled ? textarea : undefined}
      footer={
        <ActionRow
          overflowLabel="More quote actions"
          primary={
            <Button onClick={close} disabled={tooLong}>
              {commentsEnabled && changed ? 'Save' : 'Done'}
            </Button>
          }
          secondary={
            <Button variant="ghost" onClick={goToSource}>
              Go to source
            </Button>
          }
          overflow={[
            {
              key: 'remove',
              label: 'Remove from reply',
              tone: 'danger',
              onSelect: onRemove,
            },
          ]}
        />
      }
    >
      <CitationExcerpt citation={citation} />
      {commentsEnabled && (
        <div className="citation-editor__comment">
          <label htmlFor={commentId}>Comment (optional)</label>
          <textarea
            ref={textarea}
            id={commentId}
            value={draft}
            rows={3}
            placeholder="What should the agent do with this?"
            aria-invalid={tooLong || undefined}
            aria-describedby={
              tooLong || !coarse ? `${commentId}-hint` : undefined
            }
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === 'Enter' && !event.shiftKey && !event.altKey) {
                event.preventDefault();
                // Enter saves; it never discards a comment too long to save.
                if (!tooLong) close();
              }
            }}
          />
          {(tooLong || !coarse) && (
            <p id={`${commentId}-hint`} className="citation-editor__hint">
              {tooLong
                ? `Shorten the comment to ${MAX_CITATION_COMMENT_CHARS.toLocaleString()} characters to save it.`
                : 'Enter saves. Shift+Enter adds a line.'}
            </p>
          )}
        </div>
      )}
    </Dialog>
  );
}
