import { createContext } from 'react';
import type { ApiRequestScope } from './client/http.js';

/** Host binding for session lists. */
export const OrchestrationSessionsContext = createContext<{
  scope:
    | (ApiRequestScope & {
        isCurrent?: () => boolean;
        requiresEnrolledCredential?: boolean;
      })
    | undefined;
  streamLive: boolean;
} | null>(null);
