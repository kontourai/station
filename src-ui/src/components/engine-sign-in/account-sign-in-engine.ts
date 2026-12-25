/** The engines whose own login Station can run from its sign-in sheet. */
export type AccountSignInEngine = 'claude' | 'codex';

export const isAccountSignInEngine = (id: string): id is AccountSignInEngine =>
  id === 'claude' || id === 'codex';
