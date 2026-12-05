import type { RunSummary } from '@kontourai/station-contracts/runs';
import { useCallback, useRef, useState } from 'react';
import { useFetchRunOutputRef } from '../../hooks/useScheduler';

/**
 * What the run-output dialog shows. Each kind is a different fact, and only
 * `text` is the run's recorded output:
 *
 * - `loading`: the read is on the wire.
 * - `text`: the output Station fetched. The only kind Download offers.
 * - `note`: the run recorded no output; this is its own failure message, or
 *   "No output available". Not output, so not downloadable.
 * - `error`: the read failed. Retry reads again; nothing is downloadable.
 *
 * A single string slot used to hold all four ("Failed to load output" was
 * offered as a download).
 */
export type RunOutputView =
  | { kind: 'loading' }
  | { kind: 'text'; content: string }
  | { kind: 'note'; text: string }
  | { kind: 'error' };

/**
 * The output of one run at a time, selected by its run id and read by its
 * output reference.
 *
 * Selection is the run, not a row position, and an answer is applied only
 * while the run that asked for it is still the selected one: a late response
 * for a run the reader has moved off can no longer replace the one on screen.
 */
export function useRunOutput() {
  const { mutateAsync } = useFetchRunOutputRef();
  const [selected, setSelected] = useState<{
    run: RunSummary;
    view: RunOutputView;
  } | null>(null);
  const current = useRef<string | null>(null);

  const open = useCallback(
    async (run: RunSummary) => {
      current.current = run.runId;
      const show = (view: RunOutputView) => {
        if (current.current === run.runId) setSelected({ run, view });
      };
      show({ kind: 'loading' });
      const outputRef = run.outputRef;
      if (!outputRef) {
        show({
          kind: 'note',
          text: run.failureMessage || 'No output available',
        });
        return;
      }
      try {
        const data = await mutateAsync(outputRef);
        show({ kind: 'text', content: String(data.content) });
      } catch {
        show({ kind: 'error' });
      }
    },
    [mutateAsync],
  );

  const close = useCallback(() => {
    current.current = null;
    setSelected(null);
  }, []);

  return { selected, open, close };
}
