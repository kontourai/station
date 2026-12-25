import { useGitStatusQuery } from '@kontourai/station-sdk';
import { useEffect, useState } from 'react';
import { Button } from '../components/Button';
import { Empty, ErrorState } from '../components/state';
import { userFacingErrorMessage } from '../utils/errorText';

/**
 * In place of a tool that cannot tell where its chat works. Not the Project's
 * folder: a commit there could be meant for the chat's.
 */
export function ChatFolderUnknown({
  error,
  retry,
}: {
  error: unknown;
  retry: () => void;
}) {
  return (
    <ErrorState
      variant="compact"
      title="Couldn’t tell which folder this chat uses"
      description={userFacingErrorMessage(error)}
      action={<Button onClick={retry}>Try now</Button>}
    />
  );
}

/** How often a folder that is gone is looked for, while this is on the screen. */
const LOOK_AGAIN_MS = 5_000;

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
