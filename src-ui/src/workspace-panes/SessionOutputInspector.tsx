import type { StationBasisPaneRequestScope } from '@kontourai/station-basis-pane/station-basis-pane';
import type { StationSessionOutputRow } from '@kontourai/station-contracts/session-inventory';
import {
  SessionOutputsRequestError,
  useSessionOutputInspection,
} from '@kontourai/station-sdk/session-outputs';
import { useEffect, useMemo } from 'react';
import {
  ResponsiveDialogHeader,
  ResponsiveDialogSurface,
} from '../components/ResponsiveDialogSurface';
import { ErrorState, SkeletonBlock } from '../components/state';

export function SessionOutputInspector({
  row,
  requestScope,
  returnFocusTarget,
  onClose,
  onUnavailable,
}: {
  row: StationSessionOutputRow;
  requestScope: StationBasisPaneRequestScope;
  returnFocusTarget: HTMLElement | null;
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
  return (
    <ResponsiveDialogSurface
      layer="dialog"
      ariaLabel="Session output"
      returnFocusTarget={returnFocusTarget}
      onClose={onClose}
    >
      <ResponsiveDialogHeader
        title="Session output"
        closeLabel="Close Session output"
        onClose={onClose}
      />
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
      {inspection.data?.kind === 'metadata' ? (
        <p>
          {row.output.descriptor.kind === 'pull-request'
            ? 'Metadata only. This pull request is live external state.'
            : "There's no preview for this kind of file. Keep it in a Task to download it."}
        </p>
      ) : null}
      {inspection.data?.kind === 'text' ? (
        <pre className="session-output-inspector__text">
          {inspection.data.text}
        </pre>
      ) : null}
      {inspection.data?.kind === 'image' && imageUrl ? (
        <img
          className="session-output-inspector__image"
          src={imageUrl}
          alt="Declared Session output"
        />
      ) : null}
    </ResponsiveDialogSurface>
  );
}
