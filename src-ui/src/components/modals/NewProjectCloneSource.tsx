import { useId, useState } from 'react';
import type { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import type { useNewProjectClone } from '../../hooks/useNewProjectClone';
import type { useNewProjectModalState } from '../../hooks/useNewProjectModalState';
import { Button } from '../Button';
import { GitHubSignInCard } from '../GitHubSignInCard';
import { ErrorState } from '../state';
import { GitMissingNotice } from './GitMissingNotice';
import { RepositoryProviderPicker } from './RepositoryProviderPicker';
import './CloneNotice.css';

type NewProjectModalState = ReturnType<typeof useNewProjectModalState>;
type Clone = ReturnType<typeof useNewProjectClone>;

/** "Clone from Git": where to clone from, and a failure kept beside it. */
export function NewProjectCloneSource({
  state,
  clone,
  scope,
  stationName,
  onUseFolder,
}: {
  state: NewProjectModalState;
  clone: Clone;
  scope: NonNullable<ReturnType<typeof useHostRequestAuthorityScope>>;
  stationName: string;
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
  // Only a failure the address may have caused marks the address.
  const flagged = clone.malformed || failure?.address === true;
  if (clone.gitMissing)
    return (
      <GitMissingNotice stationName={stationName} onUseFolder={onUseFolder} />
    );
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
          aria-label="Address of the repository"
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
      {failure?.gitHubSignIn && (
        <div id={reasonId} className="clone-notice-slot">
          <GitHubSignInCard
            authority={scope}
            stationName={stationName}
            title="This repository needs a GitHub sign-in"
            forRefusedCopy
            onSignedIn={clone.create}
          />
        </div>
      )}
      {failure && !failure.gitHubSignIn && (
        <div id={reasonId} className="clone-notice-slot">
          <ErrorState
            variant="compact"
            className="clone-notice"
            title={failure.title}
            description={
              failure.reason ??
              `Check the address, and that ${stationName}'s computer can open it.`
            }
            action={
              (onUseFolder || failure.details.length > 0) && (
                <>
                  {onUseFolder && (
                    <Button variant="ghost" tone="link" onClick={onUseFolder}>
                      Use a folder instead
                    </Button>
                  )}
                  {failure.details.length > 0 && (
                    <Button
                      variant="ghost"
                      tone="link"
                      aria-expanded={detailsOpen}
                      aria-controls={detailsId}
                      onClick={() => setDetailsOpen((open) => !open)}
                    >
                      Details
                    </Button>
                  )}
                  {detailsOpen && failure.details.length > 0 && (
                    <div className="clone-notice__details" id={detailsId}>
                      {failure.details.map((line) => (
                        <p key={line}>{line}</p>
                      ))}
                    </div>
                  )}
                </>
              )
            }
          />
        </div>
      )}
    </>
  );
}
