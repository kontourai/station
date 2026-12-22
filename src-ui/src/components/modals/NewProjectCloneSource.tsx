import { useId, useState } from 'react';
import type { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import type { useNewProjectClone } from '../../hooks/useNewProjectClone';
import type { useNewProjectModalState } from '../../hooks/useNewProjectModalState';
import { useLocale } from '../../i18n/LocaleContext';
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
  const locale = useLocale();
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
          aria-label={locale.ui('Repository URL')}
          value={draft.cloneUrl}
          dir="ltr"
          translate="no"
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
            {...locale.textProps}
            className="new-project-modal__field-error"
            id={problemId}
            role="alert"
          >
            {locale.ui("That doesn't look like a Git URL")}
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
                      {...locale.textProps}
                      type="button"
                      variant="secondary"
                      className="new-project-modal__try-again"
                      onClick={clone.create}
                    >
                      {locale.ui('Try again')}
                    </Button>
                    {onUseFolder && (
                      <Button
                        {...locale.textProps}
                        variant="ghost"
                        tone="link"
                        onClick={onUseFolder}
                      >
                        {locale.ui('Use a folder instead')}
                      </Button>
                    )}
                  </div>
                  {failure.details.length > 0 && (
                    <Button
                      {...locale.textProps}
                      variant="ghost"
                      tone="link"
                      className="new-project-modal__clone-failure-toggle"
                      aria-expanded={detailsOpen}
                      aria-controls={detailsId}
                      onClick={() => setDetailsOpen((open) => !open)}
                    >
                      {locale.ui('Details')}
                    </Button>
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
