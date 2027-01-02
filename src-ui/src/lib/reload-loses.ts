/** `start`: one that was pressed and waits; it doesn't go on after a reload. */
export type LostByReload = 'text' | 'files' | 'start';

const boxes = new Set<() => readonly LostByReload[]>();

/** Each start box answers for itself while it is on the page. */
export function answerForReload(ask: () => readonly LostByReload[]) {
  boxes.add(ask);
  return () => {
    boxes.delete(ask);
  };
}

/**
 * What loading this page again right now would lose from the boxes that start a
 * chat; empty when nothing. Ask the person before a reload that loses some.
 */
export const reloadWouldLose = (): LostByReload[] => [
  ...new Set([...boxes].flatMap((ask) => ask())),
];
