import { ActionRow } from '../../components/ActionRow';
import { Button } from '../../components/Button';
import { NewChatGlyph, RefreshGlyph } from '../../components/icons/Glyph';

export function BoardToolbar({
  edit,
  saved,
  actions,
}: {
  edit: {
    preview: boolean;
    valid: boolean;
    changed: boolean;
    pending: boolean;
    proposal: boolean;
  } | null;
  saved: boolean;
  actions: {
    cancel: () => void;
    preview: () => void;
    save: () => void;
    refresh: () => void;
    chat: () => void;
    edit: () => void;
  };
}) {
  const chat = (
    <Button variant={saved ? 'secondary' : 'primary'} onClick={actions.chat}>
      <NewChatGlyph />
      Build with chat
    </Button>
  );
  return (
    <div className="personal-board__toolbar">
      {edit ? (
        <div>
          <span>{edit.preview ? 'Preview · not saved' : 'Editing Board'}</span>
          <Button
            variant="ghost"
            disabled={edit.pending}
            onClick={actions.cancel}
          >
            Cancel
          </Button>
        </div>
      ) : (
        <Button
          variant="ghost"
          aria-label="Refresh Board"
          title="Refresh this Board"
          onClick={actions.refresh}
        >
          <RefreshGlyph />
        </Button>
      )}
      <ActionRow
        align="end"
        overflowLabel="Board actions"
        secondary={
          edit ? (
            <Button
              disabled={edit.pending || !edit.valid}
              onClick={actions.preview}
            >
              {edit.preview ? 'Keep editing' : 'Preview'}
            </Button>
          ) : saved ? (
            chat
          ) : null
        }
        primary={
          edit ? (
            <Button
              variant="primary"
              pending={edit.pending}
              disabled={!edit.valid || edit.changed}
              onClick={actions.save}
            >
              {edit.proposal ? 'Apply Board' : 'Save Board'}
            </Button>
          ) : saved ? (
            <Button variant="primary" onClick={actions.edit}>
              Edit Board
            </Button>
          ) : (
            chat
          )
        }
      />
    </div>
  );
}
