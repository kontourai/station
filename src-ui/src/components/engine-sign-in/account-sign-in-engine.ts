import { engineAsksForSignIn } from '@kontourai/station-contracts/tool';

/** The engines whose own login Station can run from its sign-in sheet. */
export type AccountSignInEngine = 'claude' | 'codex';

export const isAccountSignInEngine = (id: string): id is AccountSignInEngine =>
  id === 'claude' || id === 'codex';

/** What says that an engine waits for a sign-in, and what may start on it. */
export const SIGN_IN_QUERIES = [
  ['connections'],
  ['model-picker-catalog'],
  ['agents'],
  ['attention'],
];

/** Muse's accounts are on its page, and a remote engine takes a key there. */
const SIGNS_IN_ON_ITS_PAGE = new Set(['muse', 'station', 'remote-task']);

/** Whether the sign-in can be shown where the person is. */
export const signsInHere = (id: string): boolean =>
  !SIGNS_IN_ON_ITS_PAGE.has(id);

/** Whether to offer the engine's own login on its page and in the list. */
export const asksForSignIn = (
  connection: Parameters<typeof engineAsksForSignIn>[0],
): boolean =>
  isAccountSignInEngine(connection.id) && engineAsksForSignIn(connection);
