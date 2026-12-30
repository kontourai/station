import { Button } from '../Button';
import { ErrorState } from '../state';
import './CloneNotice.css';

/**
 * Said before a clone is tried: without Git on the Station computer it can
 * only fail, and the address would get the blame. An action that installs Git
 * belongs beside "Use a folder".
 */
export function GitMissingNotice({
  stationName,
  onUseFolder,
}: {
  stationName: string;
  /** Absent where no folder can be chosen instead. */
  onUseFolder?: () => void;
}) {
  return (
    <ErrorState
      variant="compact"
      className="clone-notice"
      title={`Git isn't installed on ${stationName}.`}
      description={
        onUseFolder
          ? 'Install it, or use a folder instead.'
          : 'Install it to copy a repository there.'
      }
      action={
        onUseFolder && (
          <Button variant="secondary" onClick={onUseFolder}>
            Use a folder
          </Button>
        )
      }
    />
  );
}
