import { createContext } from 'react';
// The transcript owner already observes preview changes. Avoid a query observer per answer.
export const FollowUpEnabled = createContext(false);
