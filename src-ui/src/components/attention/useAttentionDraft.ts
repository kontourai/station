import { createContext, useContext, useLayoutEffect } from 'react';

export type AttentionEditState = 'clean' | 'dirty' | 'sending';

// Only the selected detail owns the inbox navigation guard.
export const AttentionDraftContext = createContext<
  ((state: AttentionEditState) => void) | null
>(null);

export function useAttentionDraft(dirty: boolean, pending: boolean) {
  const report = useContext(AttentionDraftContext);
  const state = pending ? 'sending' : dirty ? 'dirty' : 'clean';
  useLayoutEffect(() => {
    if (!report) return;
    report(state);
    return () => report('clean');
  }, [report, state]);
}
