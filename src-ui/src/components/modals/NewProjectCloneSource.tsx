import { useId, useState } from 'react';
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
  /** Absent for a client that cannot choose a folder on the host. */
  onUseFolder?: () => void;
}) {
  const { draft } = state;
  const urlId = useId();
  const problemId = useId();
  const reasonId = useId();
  const detailsId = useId();
  const [detailsOpen, setDetailsOpen] = useState(false);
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
          aria-describedby={
            clone.malformed ? problemId : failure ? reasonId : undefined
          }
          onChange={(event) => clone.changeSource({ url: event.target.value })}
          onBlur={clone.checkUrl}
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
        <div id={reasonId}>
          <ErrorState
            variant="compact"
            className="new-project-modal__clone-failure"
            title={failure.title}
            description={failure.reason}
            action={
              <>
                <div className="new-project-modal__clone-failure-bar">
                  <div className="new-project-modal__clone-failure-actions">
                    <Button
                      type="button"
                      variant="secondary"
                      className="new-project-modal__try-again"
                      onClick={clone.create}
                    >
                      Try again
                    </Button>
                    {onUseFolder && (
                      <button
                        type="button"
                        className="button button--link"
                        onClick={onUseFolder}
                      >
                        Use a folder instead
                      </button>
                    )}
                  </div>
                  {failure.details.length > 0 && (
                    <button
                      type="button"
                      className="button button--link new-project-modal__clone-failure-toggle"
                      aria-expanded={detailsOpen}
                      aria-controls={detailsId}
                      onClick={() => setDetailsOpen((open) => !open)}
                    >
                      Details
                    </button>
                  )}
                </div>
                {detailsOpen && failure.details.length > 0 && (
                  <div
                    className="new-project-modal__clone-failure-details"
                    id={detailsId}
                  >
                    {failure.details.map((line) => (
                      <p key={line}>{line}</p>
                    ))}
                  </div>
                )}
              </>
            }
          />
        </div>
      )}
    </>
  );
}
