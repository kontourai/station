import { useGitStatusQuery } from '@kontourai/station-sdk';
import { useEffect, useRef, useState } from 'react';
import { Button } from '../components/Button';
import { Empty, ErrorState } from '../components/state';
import { userFacingErrorMessage } from '../utils/errorText';

/** How often Station asks again while one of these is on the screen. */
const LOOK_AGAIN_MS = 5_000;

/**
 * In place of a tool that cannot tell where its chat works, until it can. Not
 * the Project's folder: a commit there could be meant for the chat's.
 */
export function ChatFolderUnknown({
  error,
  retry,
}: {
  /** Null when Station answered, but doesn't list the chat. */
  error: unknown;
  retry: () => void;
}) {
  const ask = useRef(retry);
  ask.current = retry;
  useEffect(() => {
    const again = setInterval(() => ask.current(), LOOK_AGAIN_MS);
    return () => clearInterval(again);
  }, []);
  return (
    <ErrorState
      variant="compact"
      title="Couldn’t tell which folder this chat uses"
      description={`${error ? userFacingErrorMessage(error) : 'This chat isn’t in Station’s list yet.'} Station keeps looking.`}
      action={<Button onClick={retry}>Try now</Button>}
    />
  );
}

/** In place of a tool whose chat runs on another computer. */
export function ChatElsewhere() {
  return (
    <Empty
      variant="compact"
      label="This chat runs on another computer"
      description="Its files are there too. Open a chat that runs here to work with files on this computer."
    />
  );
}

/**
 * In place of a tool whose chat worked in a separate copy that was removed.
 * Never the main folder instead: it is not where this chat worked. A disk that
 * comes back brings the tool back with it.
 */
export function GoneCopy({
  projectSlug,
  folder,
  onBack,
}: {
  projectSlug: string;
  folder: string;
  onBack: () => void;
}) {
  const [since] = useState(() => Date.now());
  const { data, dataUpdatedAt } = useGitStatusQuery(
    { projectSlug, workingDir: folder },
    { refetchInterval: LOOK_AGAIN_MS },
  );
  // Only an answer from after it went: the one before still says it is there.
  const back =
    dataUpdatedAt > since && !!data && (data.isRepo || !data.folderMissing);
  useEffect(() => {
    if (back) onBack();
  }, [back, onBack]);
  return (
    <Empty
      variant="compact"
      label="This chat’s separate copy is gone"
      description="Its folder was removed, so there are no files or changes to show."
    />
  );
}
