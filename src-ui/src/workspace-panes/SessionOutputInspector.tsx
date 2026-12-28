import type { StationBasisPaneRequestScope } from '@kontourai/station-basis-pane/station-basis-pane';
import type { StationSessionOutputRow } from '@kontourai/station-contracts/session-inventory';
import { authenticatedFetch } from '@kontourai/station-sdk';
import {
  SessionOutputsRequestError,
  useSessionOutputInspection,
} from '@kontourai/station-sdk/session-outputs';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '../components/Button';
import { Dialog } from '../components/Dialog';
import { ErrorState, SkeletonBlock } from '../components/state';
import { OutcomeChip } from '../components/WriteOutcome';

export function SessionOutputInspector({
  row,
  requestScope,
  returnFocusTarget,
  openInFolder,
  onShown,
  onClose,
  onUnavailable,
}: {
  row: StationSessionOutputRow;
  requestScope: StationBasisPaneRequestScope;
  returnFocusTarget: HTMLElement | null;
  /**
   * Opens the file where the chat's own file links open. Used while the folder
   * still has the delivered version; anything else is shown here.
   */
  openInFolder?: () => void;
  /** The content is shown here, in the window. */
  onShown?: () => void;
  onClose(): void;
  onUnavailable(): void;
}) {
  const inspection = useSessionOutputInspection(
    row.output.ref.sessionId,
    row.output.ref.eventId,
    { enabled: true, requestScope },
  );
  const imageUrl = useMemo(() => {
    if (inspection.data?.kind !== 'image') return null;
    try {
      const bytes = Uint8Array.from(atob(inspection.data.data), (unit) =>
        unit.charCodeAt(0),
      );
      return URL.createObjectURL(
        new Blob([bytes], { type: inspection.data.mediaType }),
      );
    } catch {
      return null;
    }
  }, [inspection.data]);
  useEffect(
    () => () => {
      if (imageUrl) URL.revokeObjectURL(imageUrl);
    },
    [imageUrl],
  );
  // Station answered, and could not read the file: that is said here. Any other
  // refusal may mean that this reader lost access, so the window closes.
  const { error } = inspection;
  const unreadable =
    error instanceof SessionOutputsRequestError && error.status === 503;
  const changed = unreadable && error.code === 'session-output-changed';
  const folderGone = unreadable && error.code === 'session-output-folder-gone';
  const closes = !!error && !unreadable;
  useEffect(() => {
    if (closes) onUnavailable();
  }, [closes, onUnavailable]);
  const { data } = inspection;
  const openHere = data?.folderFile === 'same' ? openInFolder : undefined;
  const opens = useRef(openHere);
  opens.current = openHere;
  const opensInFolder = openHere !== undefined;
  useEffect(() => {
    if (!opensInFolder) return;
    onClose();
    opens.current?.();
  }, [opensInFolder, onClose]);
  // Until it is known where the file opens there is no window, or one would
  // show and go again.
  const waits = opensInFolder || (!!openInFolder && inspection.isLoading);
  const shown = useRef(onShown);
  shown.current = onShown;
  useEffect(() => {
    if (!waits) shown.current?.();
  }, [waits]);
  if (opensInFolder) return null;
  if (waits)
    return (
      <span role="status" className="sr-only">
        Opening…
      </span>
    );
  const { descriptor } = row.output;
  const name = outputName(row);
  return (
    <Dialog
      title={name}
      subtitle={
        descriptor.kind === 'workspace-file' && descriptor.relativePath !== name
          ? descriptor.relativePath
          : undefined
      }
      closeLabel={`Close ${name}`}
      size="lg"
      returnFocusTarget={returnFocusTarget}
      onClose={onClose}
      footer={
        data?.keptRef ? (
          <KeptFileDownload
            fileRef={data.keptRef}
            name={
              descriptor.kind === 'workspace-file'
                ? basename(descriptor.relativePath)
                : name
            }
            requestScope={requestScope}
          />
        ) : undefined
      }
    >
      {inspection.isLoading ? (
        <SkeletonBlock count={3} label="Loading output" />
      ) : null}
      {closes ? <ErrorState title="This output is unavailable." /> : null}
      {changed ? (
        <ErrorState
          title="This isn't the file the agent delivered any more"
          description="It was changed, moved or deleted since. Ask the agent for it again."
        />
      ) : folderGone ? (
        <ErrorState
          title="The folder this file was in is gone"
          description="Station has no copy of the file. Ask the agent for it again."
        />
      ) : unreadable ? (
        <ErrorState
          title="Station couldn't open this file"
          description="Try again, or ask the agent for it again."
          onRetry={() => void inspection.refetch()}
          retrying={inspection.isFetching}
        />
      ) : null}
      {data?.folderFile === 'changed' ? (
        <p className="session-output-inspector__folder">
          The file in the folder has changed since. This is the version the
          agent delivered.
        </p>
      ) : data?.folderFile === 'gone' ? (
        <p className="session-output-inspector__folder">
          The file is no longer in its folder. This is the copy kept with the
          chat.
        </p>
      ) : null}
      {data?.kind === 'metadata' ? (
        <p>
          {descriptor.kind === 'pull-request'
            ? 'Metadata only. This pull request is live external state.'
            : `There's no preview for this kind of file. ${
                data.keptRef
                  ? 'Download it to open it.'
                  : 'Keep it in a Task to download it.'
              }`}
        </p>
      ) : null}
      {data?.kind === 'text' ? (
        <pre className="session-output-inspector__text">{data.text}</pre>
      ) : null}
      {data?.kind === 'image' && imageUrl ? (
        <img
          className="session-output-inspector__image"
          src={imageUrl}
          alt={name}
        />
      ) : null}
    </Dialog>
  );
}

const basename = (path: string) => path.split(/[\\/]/).at(-1) || path;

/** What the agent called it, else the file's own name or the pull request. */
function outputName({ output }: StationSessionOutputRow): string {
  const { descriptor, label } = output;
  if (label) return label;
  return descriptor.kind === 'workspace-file'
    ? basename(descriptor.relativePath)
    : `${descriptor.repository.owner}/${descriptor.repository.name} #${descriptor.ref}`;
}

/** The chat's copy as a file. Station serves the bytes, never a page of them. */
function KeptFileDownload({
  fileRef,
  name,
  requestScope,
}: {
  fileRef: string;
  name: string;
  requestScope: StationBasisPaneRequestScope;
}) {
  const [state, setState] = useState<'ready' | 'loading' | 'failed'>('ready');
  const download = async () => {
    setState('loading');
    try {
      const response = await authenticatedFetch(
        `${requestScope.apiBase}/api/attachments/${encodeURIComponent(fileRef)}`,
        { requestScope },
      );
      if (!response.ok) throw new Error('The file could not be read');
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement('a');
      link.href = url;
      link.download = name;
      link.click();
      URL.revokeObjectURL(url);
      setState('ready');
    } catch {
      setState('failed');
    }
  };
  return (
    <>
      {state === 'failed' ? (
        <OutcomeChip
          tone="negative"
          chip="Not downloaded"
          hover="Station couldn't read the kept copy. Try again."
          lead
        />
      ) : null}
      <Button
        variant="primary"
        pending={state === 'loading'}
        pendingLabel="Downloading…"
        onClick={() => void download()}
      >
        Download
      </Button>
    </>
  );
}
