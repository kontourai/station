import type { StationBasisPaneRequestScope } from '@kontourai/station-basis-pane/station-basis-pane';
import { pullRequestWording } from '@kontourai/station-contracts/conversation-pull-request-links';
import type { StationSessionOutputRow } from '@kontourai/station-contracts/session-inventory';
import { authenticatedFetch } from '@kontourai/station-sdk';
import {
  SessionOutputsRequestError,
  useSessionOutputInspection,
} from '@kontourai/station-sdk/session-outputs';
import {
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Button } from '../components/Button';
import { Dialog } from '../components/Dialog';
import { FileText } from '../components/FileText';
import { ErrorState, SkeletonBlock } from '../components/state';
import { OutcomeChip } from '../components/WriteOutcome';
import { basename, outputName } from './outputName';

export function SessionOutputInspector({
  row,
  requestScope,
  returnFocusTarget,
  openInFolder,
  pending,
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
  pending?: ReactNode;
  /** The content is shown here, in the window. */
  onShown?: () => void;
  onClose(): void;
  onUnavailable?(): void;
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
  // The pane resets its selection on lost access. In Details the dialog
  // itself reports the refusal, without showing any previous content.
  const { error } = inspection;
  const unreadable =
    error instanceof SessionOutputsRequestError && error.status === 503;
  const changed = unreadable && error.code === 'session-output-changed';
  const folderGone = unreadable && error.code === 'session-output-folder-gone';
  const unavailable = !!error && !unreadable;
  useEffect(() => {
    if (unavailable) onUnavailable?.();
  }, [unavailable, onUnavailable]);
  const { data } = inspection;
  const opensInFolder = data?.folderFile === 'same' && !!openInFolder;
  const opened = useRef(false);
  useEffect(() => {
    if (!opensInFolder || opened.current) return;
    opened.current = true;
    onClose();
    openInFolder();
  }, [opensInFolder, onClose, openInFolder]);
  // Until it is known where the file opens there is no window, or one would
  // show and go again.
  const waits =
    opensInFolder ||
    (!!openInFolder && (inspection.isLoading || inspection.isFetching));
  const shown = useRef(onShown);
  shown.current = onShown;
  useLayoutEffect(() => {
    if (!waits) shown.current?.();
  }, [waits]);
  if (waits) return pending ?? null;
  const { descriptor } = row.output;
  const name = outputName(row.output);
  const fileName =
    descriptor.kind === 'workspace-file'
      ? basename(descriptor.relativePath)
      : undefined;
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
            name={fileName ?? name}
            requestScope={requestScope}
          />
        ) : undefined
      }
    >
      {inspection.isLoading ? (
        <SkeletonBlock count={3} label="Loading output" />
      ) : null}
      {unavailable ? <ErrorState title="This output is unavailable." /> : null}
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
      ) : data?.folderFile === 'unreadable' ? (
        <p className="session-output-inspector__folder">
          Station couldn't check the file in its folder. This is the copy kept
          with the chat.
        </p>
      ) : null}
      {data?.kind === 'metadata' ? (
        <p>
          {descriptor.kind === 'pull-request'
            ? `Metadata only. This ${pullRequestWording(descriptor).noun} is live external state.`
            : `There's no preview for this kind of file. ${
                data.keptRef
                  ? 'Download it to open it.'
                  : 'Keep it in a Task to download it.'
              }`}
        </p>
      ) : null}
      {data?.kind === 'text' ? (
        <FileText path={fileName ?? ''} text={data.text} />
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
  const [loading, setLoading] = useState(false);
  const [failure, setFailure] = useState<string>();
  const download = async () => {
    setLoading(true);
    setFailure(undefined);
    try {
      const response = await authenticatedFetch(
        `${requestScope.apiBase}/api/attachments/${encodeURIComponent(fileRef)}`,
        { requestScope },
      );
      if (!response.ok) {
        setFailure(
          response.status === 404
            ? 'the copy is gone'
            : 'Station reported an error',
        );
        return;
      }
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement('a');
      link.href = url;
      link.download = name;
      link.click();
      URL.revokeObjectURL(url);
    } catch {
      setFailure('no connection');
    } finally {
      setLoading(false);
    }
  };
  return (
    <>
      {failure ? (
        <OutcomeChip
          tone="negative"
          chip={`Couldn't download: ${failure}`}
          lead
        />
      ) : null}
      <Button
        variant="primary"
        pending={loading}
        pendingLabel="Downloading…"
        onClick={() => void download()}
      >
        {failure ? 'Try again' : 'Download'}
      </Button>
    </>
  );
}
