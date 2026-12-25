/** How long an ended program's remaining output is waited for. */
export const LAST_OUTPUT_GRACE_MS = 200;

/** Calls `ended` once this output of a program has been read to its end. */
type OutputEnd = (ended: () => void) => unknown;

interface EndingChild {
  once(
    event: 'exit',
    listener: (code: number | null, signal: NodeJS.Signals | null) => void,
  ): unknown;
}

/**
 * Calls `listener` when `child` has ended and what it said before that has been
 * read. Node reports an end as soon as it learns of it, which can be before it
 * reads the last output (128 of 11,356 programs, four at a time, on Linux), so
 * acting on `exit` alone can lose a program's last words.
 *
 * Waits for `LAST_OUTPUT_GRACE_MS` at most: a process the child left behind can
 * hold its output open for as long as it runs.
 */
export function onExitAfterLastOutput(
  child: EndingChild,
  outputs: readonly OutputEnd[],
  listener: (code: number | null, signal: NodeJS.Signals | null) => void,
): void {
  let open = outputs.length;
  let deliver: (() => void) | undefined;
  for (const output of outputs)
    output(() => {
      open -= 1;
      if (open === 0) deliver?.();
    });
  child.once('exit', (code, signal) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    deliver = () => {
      deliver = undefined;
      clearTimeout(timer);
      listener(code, signal);
    };
    if (open === 0) deliver();
    else timer = setTimeout(deliver, LAST_OUTPUT_GRACE_MS);
  });
}
