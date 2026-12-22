import type { SessionMessageAnchor } from '@kontourai/station-contracts/surface-deep-link';
import { createContext, type ReactNode, useContext, useState } from 'react';

/** The consumed Chat session intent, including bounded exact-message lookup. */
export interface SessionReaderBinding {
  /** Only the mounted task reader can supply details for its own record. */
  registerTaskDetails?: (target: TaskDetailsTarget | null) => void;
  apiBase: string;
  /** Deep-linked session id of whichever placement supplied it, if any. */
  sessionId?: string;
  messageAnchor?: SessionMessageAnchor;
  /** Reveal the selected record's evidence for this activation. */
  focus?: 'evidence';
  /**
   * Monotonic activation identity, including repeated intents for the same
   * session. Supplied by the region placement, which is the only one that
   * delivers an intent at all.
   */
  intentToken?: number;
  /** Region placement only, for the same reason as `intentToken`. */
}

export interface TaskDetailsTarget {
  threadId: string;
  open: boolean;
  show(trigger: HTMLElement | null): void;
}

// The reader owns approval actions, paging and virtualized row jumps. Mount
// Work in this dock's inspector without a second reader or a global registry.
export interface WorkTarget {
  conversationId: string;
  sessionId: string;
  projectId?: string;
  taskId?: string;
  inline: boolean;
  requestScope: { apiBase: string; authorityKey: string; isCurrent(): boolean };
  running?: ReactNode;
  close(): void;
}
export const WorkOutletContext = createContext<
  (WorkTarget & { node: HTMLElement }) | null
>(null);
export const WorkMountContext = createContext<
  ((node: HTMLElement | null) => void) | null
>(null);

const SessionReaderContext = createContext<SessionReaderBinding | null>(null);

export function SessionReaderBindingProvider({
  binding,
  work,
  children,
}: {
  binding: SessionReaderBinding;
  work?: WorkTarget;
  children: ReactNode;
}) {
  const [node, mount] = useState<HTMLElement | null>(null);
  return (
    <SessionReaderContext.Provider value={binding}>
      <WorkMountContext.Provider value={mount}>
        <WorkOutletContext.Provider
          value={work && node ? { ...work, node } : null}
        >
          {children}
        </WorkOutletContext.Provider>
      </WorkMountContext.Provider>
    </SessionReaderContext.Provider>
  );
}

export function useSessionReaderBinding(): SessionReaderBinding | null {
  return useContext(SessionReaderContext);
}
