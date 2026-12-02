import type { ReactNode } from 'react';
import './Tag.css';

/**
 * A short sentence-case label beside a name: "Proxy", "Local", "Default for new
 * chats". It has no tone, because colour stays reserved for status (see
 * `StatusPill`). The kit's `Badge` is an uppercase mono tag for a different job.
 */
export function Tag({ children }: { children: ReactNode }) {
  return <span className="tag">{children}</span>;
}
