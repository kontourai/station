/** Opens the bell's list from outside the header, which owns it. */
const openers = new Set<() => void>();

export function registerBellPanel(open: () => void): () => void {
  openers.add(open);
  return () => openers.delete(open);
}

/** False where no header is on screen, so the caller can go to the Inbox. */
export function openBellPanel(): boolean {
  for (const open of openers) open();
  return openers.size > 0;
}
