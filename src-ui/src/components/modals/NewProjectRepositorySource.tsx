import { currentDeviceNoun } from '@kontourai/station-connect/current-device';
import type { RepositoryAcquisition } from '@kontourai/station-contracts/project';
import { isLocalCloneSource } from '@kontourai/station-contracts/project-identity';
import {
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useActiveStationName } from '../../hooks/useActiveStationName';
import { useGitMissing } from '../../hooks/useGitMissing';
import { useRepositoryAcquisition } from '../../hooks/useRepositoryAcquisition';
import { userFacingErrorMessage } from '../../utils/errorText';
import { ActionRow } from '../ActionRow';
import { Button } from '../Button';
import { GitHubSignInCard } from '../GitHubSignInCard';
import { GitMissingNotice } from './GitMissingNotice';
import { RepositoryProviderPicker } from './RepositoryProviderPicker';

/** The address without its scheme and user, as Station compares it. */
const isOnThisStation = (address: string) =>
  isLocalCloneSource(
    address.trim().replace(/^[a-z][a-z0-9+.-]*:\/\/(?:[^@/]*@)?/i, ''),
  );

interface Props {
  expanded?: boolean;
  /**
   * The repository becomes part of the Project, which names it by an address
   * that works on other Stations too. A path is refused before anything is
   * copied.
   */
  remoteOnly?: boolean;
  onUseCheckout: (path: string, name: string, acquisitionId: string) => void;
  onBusyChange: (busy: boolean) => void;
}

export function NewProjectRepositorySource(props: Props) {
  const scope = useHostRequestAuthorityScope();
  const stationName = useActiveStationName() ?? 'the connected Station';
  if (!scope) return null;
  return (
    <RepositorySourceControls
      key={JSON.stringify([scope.apiBase, scope.authorityKey])}
      {...props}
      scope={scope}
      stationName={stationName}
    />
  );
}

function RepositorySourceControls({
  scope,
  onUseCheckout,
  onBusyChange,
  stationName,
  expanded,
  remoteOnly,
}: Props & {
  scope: NonNullable<ReturnType<typeof useHostRequestAuthorityScope>>;
  stationName: string;
}) {
  const [sourceUrl, setSourceUrl] = useState('');
  const [sourceRef, setSourceRef] = useState('');
  const [subdirectory, setSubdirectory] = useState('');
  const sourceId = useId();
  const sourceFailureId = useId();
  const refId = useId();
  const subdirectoryId = useId();
  const acquireRef = useRef<HTMLButtonElement>(null);
  const sourceFieldRef = useRef<HTMLDivElement>(null);
  const restoreSource = useCallback(
    (request: {
      sourceUrl: string;
      sourceRef?: string;
      subdirectory?: string;
    }) => {
      setSourceUrl(request.sourceUrl);
      setSourceRef(request.sourceRef ?? '');
      setSubdirectory(request.subdirectory ?? '');
    },
    [],
  );
  const {
    acquire,
    begin: beginAcquisition,
    cancel,
    clear,
    failedRecord,
    operation,
    record: currentRecord,
    requestId,
    reusable,
    reuse,
    reuseSearch,
    setReuseSearch,
    setSourceFailure,
    sourceFailure,
    storageError,
  } = useRepositoryAcquisition({ scope, onRestoreSource: restoreSource });
  const record: RepositoryAcquisition | undefined = currentRecord;
  const needsGitHubSignIn =
    Boolean(sourceFailure) && failedRecord?.cause === 'github-sign-in';
  const search = new URLSearchParams({ sourceUrl: sourceUrl.trim() });
  if (sourceRef.trim()) search.set('sourceRef', sourceRef.trim());
  if (subdirectory.trim()) search.set('subdirectory', subdirectory.trim());
  useEffect(() => {
    onBusyChange(
      reuse.isPending ||
        (acquire.isPending && cancel.data?.phase !== 'cancelled'),
    );
    return () => onBusyChange(false);
  }, [acquire.isPending, cancel.data?.phase, reuse.isPending, onBusyChange]);

  // The reason is beside the URL, but the next step is Acquire, which can sit
  // below the dialog's fold. Bringing the URL field (label, input and reason)
  // and then the button into view with `nearest` shows both when they fit,
  // keeps the button in view with the reason just above it when they do not,
  // and leaves an already visible form alone. Scrolling never moves focus.
  useEffect(() => {
    if (!sourceFailure || requestId) return;
    sourceFieldRef.current?.scrollIntoView?.({ block: 'nearest' });
    acquireRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [sourceFailure, requestId]);

  function begin() {
    if (remoteOnly && isOnThisStation(sourceUrl)) {
      setSourceFailure(
        `That address only works on ${stationName}. Use one others can reach too, such as https://github.com/owner/repository.git.`,
      );
      return;
    }
    beginAcquisition({ sourceUrl, sourceRef, subdirectory });
  }
  const gitMissing = useGitMissing(scope.apiBase, true);
  const inFrame = (content: ReactNode) =>
    expanded ? (
      <div className="project-sources__form">{content}</div>
    ) : (
      <details className="new-project-modal__options">
        <summary>Start from a Git repository</summary>
        {content}
      </details>
    );
  if (gitMissing && !requestId)
    return inFrame(<GitMissingNotice stationName={stationName} />);
  return inFrame(
    <>
      <p className="editor-hint">
        Station copies the repository to {stationName} and signs in with the Git
        account set up there.
      </p>
      {!requestId ? (
        <>
          <RepositoryProviderPicker
            scope={scope}
            onChoose={(url, branch) => {
              setSourceUrl(url);
              setSourceRef(branch ?? '');
            }}
          />
          <div className="editor-field" ref={sourceFieldRef}>
            <label className="editor-label" htmlFor={sourceId}>
              Address of the repository
            </label>
            <input
              className="editor-input"
              id={sourceId}
              value={sourceUrl}
              onChange={(event) => {
                setSourceUrl(event.target.value);
                setSourceFailure('');
              }}
              placeholder="https://github.com/owner/repository.git"
              autoComplete="off"
              aria-invalid={
                sourceFailure && !needsGitHubSignIn ? true : undefined
              }
              aria-describedby={sourceFailure ? sourceFailureId : undefined}
            />
            {sourceFailure && !needsGitHubSignIn && (
              <p className="editor-error" id={sourceFailureId} role="alert">
                {sourceFailure}
              </p>
            )}
            {needsGitHubSignIn && (
              <div id={sourceFailureId}>
                <GitHubSignInCard
                  authority={scope}
                  stationName={stationName}
                  title="This repository needs a GitHub sign-in"
                  forRefusedCopy
                  onSignedIn={begin}
                />
              </div>
            )}
          </div>
          <div className="editor-field">
            <label className="editor-label" htmlFor={refId}>
              Branch or tag (optional)
            </label>
            <input
              className="editor-input"
              id={refId}
              value={sourceRef}
              onChange={(event) => {
                setSourceRef(event.target.value);
                setSourceFailure('');
              }}
              placeholder="Remote default branch"
            />
          </div>
          <div className="editor-field">
            <label className="editor-label" htmlFor={subdirectoryId}>
              Only one folder of it (optional)
            </label>
            <input
              className="editor-input"
              id={subdirectoryId}
              value={subdirectory}
              onChange={(event) => {
                setSubdirectory(event.target.value);
                setSourceFailure('');
              }}
              placeholder="packages/my-app"
            />
          </div>
          <p className="editor-hint">
            Use an HTTPS or SSH address without a password in it.
            {!remoteOnly && ` A path to a copy on ${stationName} works too.`}
          </p>
          <Button
            type="button"
            variant="secondary"
            disabled={
              !sourceUrl.trim() || reuse.isPending || reusable.isFetching
            }
            onClick={() => {
              reuse.reset();
              setReuseSearch(search);
              if (reuseSearch?.toString() === search.toString())
                void reusable.refetch();
            }}
          >
            Look for a copy that's already here
          </Button>
          {reuseSearch?.toString() === search.toString() &&
            !reusable.isFetching &&
            !reusable.isError &&
            reusable.data && (
              <section aria-label="Copies that are already here">
                <p className="editor-hint">
                  Station checks that a copy is unchanged before using it. It
                  fetches nothing newer and overwrites nothing.
                </p>
                {!reusable.data.length && <p>No copy here yet.</p>}
                {reusable.data.map((candidate) => (
                  <div key={candidate.request.requestId}>
                    <p>
                      Commit {candidate.resolvedCommit?.slice(0, 12)} ·{' '}
                      {candidate.request.sourceRef ??
                        'default branch at that time'}{' '}
                      · {candidate.request.subdirectory ?? 'whole repository'}
                    </p>
                    <Button
                      type="button"
                      disabled={reuse.isPending}
                      onClick={() => reuse.mutate(candidate.request.requestId)}
                    >
                      Check and reuse {candidate.resolvedCommit?.slice(0, 12)}
                    </Button>
                  </div>
                ))}
              </section>
            )}
          {(reusable.isError || reuse.isError) && (
            <p role="alert">
              {userFacingErrorMessage(reuse.error ?? reusable.error)} Existing
              files are preserved.
            </p>
          )}
          <Button
            ref={acquireRef}
            type="button"
            disabled={!sourceUrl.trim() || acquire.isPending || reuse.isPending}
            onClick={begin}
          >
            Add repository
          </Button>
        </>
      ) : (
        <>
          <p className="editor-hint">Operation: {requestId}</p>
          {record && (
            <p>
              {record.request.sourceUrl}
              {record.request.sourceRef ? ` · ${record.request.sourceRef}` : ''}
            </p>
          )}
          {acquire.isPending && record?.phase !== 'cancelled' && (
            <p role="status">Copying the repository…</p>
          )}
          {record?.phase === 'ready' && (
            <>
              <p role="status">
                The copy is ready, at commit{' '}
                {record.resolvedCommit?.slice(0, 12)}.
              </p>
              <Button
                type="button"
                disabled={acquire.isPending}
                onClick={() => {
                  if (!scope.isCurrent()) return;
                  onUseCheckout(
                    record.workingDirectory ?? record.checkoutPath,
                    record.request.sourceUrl
                      .split(/[/:]/)
                      .filter(Boolean)
                      .pop()
                      ?.replace(/\.git$/, '') ?? 'Repository',
                    record.request.requestId,
                  );
                }}
              >
                Use this copy
              </Button>
            </>
          )}
          {record?.phase === 'cancelled' && (
            <p role="status">
              Canceled. Files that were already here stay as they are. Git may
              still finish what it was doing, but this copy can't be used.
            </p>
          )}
          {record?.phase === 'acquiring' && !acquire.isPending && (
            <p role="status">
              Station is copying. See how it went before you try again.
            </p>
          )}
          <ActionRow
            overflowLabel="More actions for this copy"
            primary={
              <Button
                type="button"
                variant="secondary"
                disabled={acquire.isPending || operation.isFetching}
                onClick={() => void operation.refetch()}
              >
                See how it went
              </Button>
            }
            overflow={[
              ...(record &&
              record.phase !== 'ready' &&
              record.phase !== 'cancelled'
                ? [
                    {
                      key: 'retry',
                      label: 'Try again',
                      disabled: acquire.isPending,
                      onSelect: () =>
                        acquire.mutate({
                          request: record.request,
                          retry: true,
                        }),
                    },
                  ]
                : []),
              ...(acquire.isPending || record?.phase === 'acquiring'
                ? [
                    {
                      key: 'cancel',
                      label: 'Cancel copying',
                      disabled: cancel.isPending,
                      onSelect: () => cancel.mutate(),
                    },
                  ]
                : []),
              {
                key: 'clear',
                label: 'Choose another repository',
                disabled: acquire.isPending && record?.phase !== 'cancelled',
                onSelect: clear,
              },
            ]}
          />
          {cancel.isError && (
            <p role="alert">{userFacingErrorMessage(cancel.error)}</p>
          )}
        </>
      )}
      {storageError && (
        <p role="alert">
          {currentDeviceNoun().sentenceStart} could not retain the operation ID.
          Keep it to inspect the result after closing this form.
        </p>
      )}
      {requestId &&
        record?.phase !== 'ready' &&
        (acquire.error || operation.error) && (
          <p role="alert">
            {userFacingErrorMessage(acquire.error ?? operation.error)}
          </p>
        )}
    </>,
  );
}
