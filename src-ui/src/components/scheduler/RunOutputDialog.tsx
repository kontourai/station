import { Button } from '../Button';
import { Dialog } from '../Dialog';
import { ErrorState, SkeletonBlock } from '../state';
import type { useRunOutput } from './useRunOutput';
import './JobDetail.css';

/** One run's recorded output, wherever its run is listed. */
export function RunOutputDialog({
  output,
  subtitle,
}: {
  output: ReturnType<typeof useRunOutput>;
  /** The automation, in the words people read. */
  subtitle: string;
}) {
  const { selected } = output;
  if (!selected) return null;
  // Only output Station fetched is downloadable: a recorded failure message
  // and a failed read are not the run's output.
  const handleDownload = () => {
    if (selected.view.kind !== 'text') return;
    const blob = new Blob([selected.view.content], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${selected.run.sourceId || 'run'}-${selected.run.attempt}.txt`;
    a.click();
    URL.revokeObjectURL(url);
  };
  return (
    <Dialog
      title="Run output"
      subtitle={subtitle}
      closeLabel="Close run output"
      onClose={output.close}
      size="lg"
      footer={
        <Button
          variant="primary"
          onClick={handleDownload}
          disabled={selected.view.kind !== 'text'}
        >
          Download
        </Button>
      }
    >
      {selected.view.kind === 'loading' ? (
        <SkeletonBlock count={3} label="Loading run output" />
      ) : selected.view.kind === 'error' ? (
        <ErrorState
          variant="compact"
          title="Couldn't load output"
          onRetry={() => void output.open(selected.run)}
        />
      ) : (
        <pre className="schedule__output-modal-body">
          {selected.view.kind === 'text'
            ? selected.view.content
            : selected.view.text}
        </pre>
      )}
    </Dialog>
  );
}
