import type { useNewProjectModalState } from '../../hooks/useNewProjectModalState';
import { CheckGlyph } from '../icons/Glyph';
import { NewProjectDirectoryField } from './NewProjectFormFields';
import { normalizeWorkingDirectory } from './project-form-utils';

type NewProjectModalState = ReturnType<typeof useNewProjectModalState>;

function changeCount(count: number): string {
  if (count === 0) return 'no uncommitted changes';
  return `${count} uncommitted ${count === 1 ? 'change' : 'changes'}`;
}

/** "A folder": the folder field, and what the server found in it. */
export function NewProjectFolderSource({
  state,
  stationName,
}: {
  state: NewProjectModalState;
  stationName: string;
}) {
  const { draft, folder, submission } = state;
  return (
    <>
      <NewProjectDirectoryField
        directory={draft.directory}
        stationName={stationName}
        error={submission.directoryError}
        notice={submission.directoryNotice}
        onDirectoryChange={(directory) => {
          if (
            normalizeWorkingDirectory(directory) !== draft.normalizedDirectory
          ) {
            draft.setIcon('');
            draft.setIconDisabled(false);
            draft.setShowIconChoices(false);
          }
          draft.setDirectory(directory);
          draft.setRepositoryAcquisition(null);
        }}
      />
      {folder && (
        <p className="new-project-modal__detected" role="status">
          <CheckGlyph aria-hidden="true" />
          <span>
            Git repository
            {folder.branch && (
              <>
                {' · branch '}
                <code>{folder.branch}</code>
              </>
            )}
            {folder.uncommittedChanges !== undefined &&
              ` · ${changeCount(folder.uncommittedChanges)}`}
          </span>
        </p>
      )}
    </>
  );
}
