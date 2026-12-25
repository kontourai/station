import { useState } from 'react';
import type { useNewProjectModalState } from '../../hooks/useNewProjectModalState';
import { CheckGlyph, FolderGlyph } from '../icons/Glyph';
import { NewProjectDirectoryField } from './NewProjectFormFields';
import { normalizeWorkingDirectory } from './project-form-utils';

type NewProjectModalState = ReturnType<typeof useNewProjectModalState>;

function changeCount(count: number): string {
  if (count === 0) return 'no uncommitted changes';
  return `${count} uncommitted ${count === 1 ? 'change' : 'changes'}`;
}

/**
 * "A folder": the folder field, and what the server found in it. The line
 * under the field always answers once the path has settled: a repository
 * root gets its branch and changes (with a check, from git's own answer);
 * any other folder says so; a path that does not exist is a field error, said
 * once the field has lost focus: while a path is still being typed it is a
 * prefix of the folder the autocomplete is offering, not a mistake. Create
 * stays disabled throughout (the form owns that).
 */
export function NewProjectFolderSource({
  state,
  stationName,
}: {
  state: NewProjectModalState;
  stationName: string;
}) {
  const { draft, submission } = state;
  const { folder } = draft;
  // True from a keystroke in the field until it loses focus. A folder that was
  // never typed here (one carried in from "Add a project for this folder")
  // has no pause to wait for, so its answer shows at once.
  const [typing, setTyping] = useState(false);
  const status =
    folder.state === 'repo' ? (
      <p className="new-project-modal__detected" role="status">
        <CheckGlyph aria-hidden="true" />
        <span>
          Git repository
          {folder.versionControl
            ? ` · ${folder.versionControl}`
            : folder.branch && (
                <>
                  {' · branch '}
                  <code>{folder.branch}</code>
                </>
              )}
          {` · ${changeCount(folder.uncommittedChanges)}`}
        </span>
      </p>
    ) : folder.state === 'plain' ? (
      <p className="new-project-modal__detected" role="status">
        <FolderGlyph aria-hidden="true" />
        <span>
          Not a Git repository
          {folder.nestedRepositories && ' · has Git repositories inside'}
        </span>
      </p>
    ) : null;
  return (
    <NewProjectDirectoryField
      directory={draft.folderPath}
      stationName={stationName}
      error={
        submission.directoryError ??
        (folder.state === 'missing' && !typing
          ? `That folder doesn't exist on ${stationName}`
          : null)
      }
      notice={submission.directoryNotice}
      status={status}
      onDirectoryBlur={() => setTyping(false)}
      onDirectoryChange={(directory) => {
        setTyping(true);
        if (
          normalizeWorkingDirectory(directory) !== draft.normalizedDirectory
        ) {
          draft.setIcon('');
          draft.setIconDisabled(false);
          draft.setShowIconChoices(false);
        }
        draft.setFolderPath(directory);
        draft.setDirectory(directory);
        draft.setRepositoryAcquisition(null);
      }}
    />
  );
}
