import { useId } from 'react';
import type { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import type { useNewProjectClone } from '../../hooks/useNewProjectClone';
import type { useNewProjectModalState } from '../../hooks/useNewProjectModalState';
import { Button } from '../Button';
import { ErrorState } from '../state';
import { RepositoryProviderPicker } from './RepositoryProviderPicker';

type NewProjectModalState = ReturnType<typeof useNewProjectModalState>;
type Clone = ReturnType<typeof useNewProjectClone>;

/** "Clone from Git": where to clone from, and a failure kept beside it. */
export function NewProjectCloneSource({
  state,
  clone,
  scope,
  onUseFolder,
}: {
  state: NewProjectModalState;
  clone: Clone;
  scope: NonNullable<ReturnType<typeof useHostRequestAuthorityScope>>;
  onUseFolder: () => void;
}) {
  const { draft } = state;
  const urlId = useId();
  const problemId = useId();
  const { failure } = clone;
  const flagged = clone.malformed || failure !== null;
  return (
    <>
      <RepositoryProviderPicker
        scope={scope}
        onChoose={(url, branch) =>
          clone.changeSource({ url, ref: branch ?? '' })
        }
      />
      <div className="editor-field">
        <input
          id={urlId}
          className="editor-input new-project-modal__url-input"
          aria-label="Repository URL"
          value={draft.cloneUrl}
          placeholder="https://github.com/owner/repository.git"
          autoComplete="off"
          spellCheck={false}
          aria-invalid={flagged ? true : undefined}
          aria-describedby={clone.malformed ? problemId : undefined}
          onChange={(event) => clone.changeSource({ url: event.target.value })}
        />
        {clone.malformed && (
          <p
            className="new-project-modal__field-error"
            id={problemId}
            role="alert"
          >
            That doesn't look like a Git URL
          </p>
        )}
      </div>
      {failure && (
        <ErrorState
          variant="compact"
          className="new-project-modal__clone-failure"
          title={
            failure.name ? `Couldn't clone ${failure.name}` : "Couldn't clone"
          }
          description={failure.reason}
          action={
            <div className="new-project-modal__clone-failure-actions">
              <Button type="button" variant="secondary" onClick={clone.create}>
                Try again
              </Button>
              <button
                type="button"
                className="button button--link"
                onClick={onUseFolder}
              >
                Use a folder instead
              </button>
              {failure.details.length > 0 && (
                <details className="new-project-modal__clone-failure-details">
                  <summary>Details</summary>
                  {failure.details.map((line) => (
                    <p key={line}>{line}</p>
                  ))}
                </details>
              )}
            </div>
          }
        />
      )}
    </>
  );
}
