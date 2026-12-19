import { useSyncExternalStore } from 'react';

interface OpenEditor {
  sessionId: string;
  citationId: string;
}

let current: OpenEditor | null = null;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

/**
 * Which citation's editor is open. The transcript opens it right after a
 * mouse cite; a composer chip opens it when tapped.
 */
export const citationEditorStore = {
  open(sessionId: string, citationId: string): void {
    current = { sessionId, citationId };
    emit();
  },
  close(): void {
    if (!current) return;
    current = null;
    emit();
  },
  get: (): OpenEditor | null => current,
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};

/** The citation id whose editor is open in this chat, if any. */
export function useOpenCitationEditor(
  sessionId: string | undefined,
): string | null {
  const open = useSyncExternalStore(
    citationEditorStore.subscribe,
    citationEditorStore.get,
    () => null,
  );
  return open && open.sessionId === sessionId ? open.citationId : null;
}
