import { currentDeviceNoun } from '@kontourai/station-connect/current-device';
import type { RepositoryAcquisition } from '@kontourai/station-contracts/project';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useActiveStationName } from '../../hooks/useActiveStationName';
import { useRepositoryAcquisition } from '../../hooks/useRepositoryAcquisition';
import { useLocale } from '../../i18n/LocaleContext';
import { userFacingErrorMessage } from '../../utils/errorText';
import { ActionRow } from '../ActionRow';
import { Button } from '../Button';
import { RepositoryProviderPicker } from './RepositoryProviderPicker';

interface Props {
  expanded?: boolean;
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
}: Props & {
  scope: NonNullable<ReturnType<typeof useHostRequestAuthorityScope>>;
  stationName: string;
}) {
  const locale = useLocale();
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
    beginAcquisition({ sourceUrl, sourceRef, subdirectory });
  }
  const controls = (
    <>
      <p className="editor-hint">
        Create a working copy via {stationName} using that Station's Git
        credentials.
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
            <label
              {...locale.textProps}
              className="editor-label"
              htmlFor={sourceId}
            >
              {locale.ui('Repository URL')}
            </label>
            <input
              className="editor-input"
              id={sourceId}
              value={sourceUrl}
              onChange={(event) => {
                setSourceUrl(event.target.value);
                setSourceFailure('');
              }}
              dir="ltr"
              translate="no"
              placeholder="https://github.com/owner/repository.git"
              autoComplete="off"
              aria-invalid={sourceFailure ? true : undefined}
              aria-describedby={sourceFailure ? sourceFailureId : undefined}
            />
            {sourceFailure && (
              <p className="editor-error" id={sourceFailureId} role="alert">
                {sourceFailure}
              </p>
            )}
          </div>
          <div className="editor-field">
            <label
              {...locale.textProps}
              className="editor-label"
              htmlFor={refId}
            >
              {locale.ui('Branch or tag (optional)')}
            </label>
            <input
              className="editor-input"
              id={refId}
              value={sourceRef}
              onChange={(event) => {
                setSourceRef(event.target.value);
                setSourceFailure('');
              }}
              dir="ltr"
              translate="no"
              placeholder={locale.ui('Remote default branch')}
            />
          </div>
          <div className="editor-field">
            <label
              {...locale.textProps}
              className="editor-label"
              htmlFor={subdirectoryId}
            >
              {locale.ui('Repository subdirectory (optional)')}
            </label>
            <input
              className="editor-input"
              id={subdirectoryId}
              value={subdirectory}
              onChange={(event) => {
                setSubdirectory(event.target.value);
                setSourceFailure('');
              }}
              dir="ltr"
              translate="no"
              placeholder="packages/my-app"
            />
          </div>
          <p className="editor-hint">
            Use HTTPS or SSH without credentials in the URL. An absolute path to
            a local Git mirror is also supported. This step requires the Station
            operator.
          </p>
          <Button
            {...locale.textProps}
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
            {locale.ui('Find existing checkouts')}
          </Button>
          {reuseSearch?.toString() === search.toString() &&
            !reusable.isFetching &&
            !reusable.isError &&
            reusable.data && (
              <section aria-label={locale.ui('Existing checkout choices')}>
                <p className="editor-hint">
                  Previously acquired copies. Reuse checks the pinned commit,
                  origin and unchanged files; it does not update from the remote
                  or overwrite edits.
                </p>
                {!reusable.data.length && (
                  <p>
                    No matching retained checkout. Acquire a new copy or choose
                    an existing folder.
                  </p>
                )}
                {reusable.data.map((candidate) => (
                  <div key={candidate.request.requestId}>
                    <p>
                      Commit {candidate.resolvedCommit?.slice(0, 12)} ·{' '}
                      {candidate.request.sourceRef ??
                        'remote default when acquired'}{' '}
                      · {candidate.request.subdirectory ?? 'repository root'}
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
            {...locale.textProps}
            ref={acquireRef}
            type="button"
            disabled={!sourceUrl.trim() || acquire.isPending || reuse.isPending}
            onClick={begin}
          >
            {locale.ui('Acquire repository')}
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
            <p {...locale.textProps} role="status">
              {locale.ui('Acquiring and verifying repository…')}
            </p>
          )}
          {record?.phase === 'ready' && (
            <>
              <p role="status">
                Working copy acquired at commit{' '}
                {record.resolvedCommit?.slice(0, 12)}.
              </p>
              <Button
                {...locale.textProps}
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
                {locale.ui('Use this checkout')}
              </Button>
            </>
          )}
          {record?.phase === 'cancelled' && (
            <p role="status">
              Acquisition cancelled. Existing files are preserved. An in-flight
              Git command may finish, but this operation cannot be used to
              create a Project.
            </p>
          )}
          {record?.phase === 'acquiring' && !acquire.isPending && (
            <p role="status">
              Acquisition was started. Check its result before retrying; an
              explicit retry preserves the earlier attempt.
            </p>
          )}
          <ActionRow
            overflowLabel="More acquisition actions"
            primary={
              <Button
                {...locale.textProps}
                type="button"
                variant="secondary"
                disabled={acquire.isPending || operation.isFetching}
                onClick={() => void operation.refetch()}
              >
                {locale.ui('Check operation')}
              </Button>
            }
            overflow={[
              ...(record &&
              record.phase !== 'ready' &&
              record.phase !== 'cancelled'
                ? [
                    {
                      key: 'retry',
                      label: 'Retry acquisition',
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
                      label: 'Cancel acquisition',
                      disabled: cancel.isPending,
                      onSelect: () => cancel.mutate(),
                    },
                  ]
                : []),
              {
                key: 'clear',
                label: 'Choose another source',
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
    </>
  );
  return expanded ? (
    <div className="project-sources__form">{controls}</div>
  ) : (
    <details className="new-project-modal__options">
      <summary>{locale.ui('Start from a Git repository')}</summary>
      {controls}
    </details>
  );
}
