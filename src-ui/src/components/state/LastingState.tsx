import type { ReactNode } from 'react';

/**
 * Marks a state that is there when the page opens and stays (an expired link,
 * a policy that applies, a managed setting). It draws nothing itself. It tells
 * `npm run lint:component-style` that this is not a message that appears after
 * an action or event; one that does uses `AttachedNotice`, `WriteOutcome` or a
 * toast.
 */
export function LastingState({ children }: { children: ReactNode }) {
  return <>{children}</>;
}
