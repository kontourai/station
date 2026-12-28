export interface AuthStatus {
  provider: string;
  status: 'valid' | 'expiring' | 'expired' | 'missing' | 'not-configured';
  expiresAt: string | null;
  message: string;
}

/**
 * Station's own words while the App that shows a sign-in has not answered:
 * being asked, or silent for now and asked again. `provider` is then the App's
 * name. It says nothing about anybody.
 */
export interface AppSignInWait extends Omit<AuthStatus, 'status'> {
  status: 'checking' | 'no-answer';
  /** The reader runs this Station, and could see to it that the App answers. */
  mayAskAgain?: true;
}

/** The words for that, where the name and the sign-in stand. */
export function appSignInWait({
  status,
  provider,
}: {
  status?: string;
  provider?: string;
}): string | undefined {
  if (status === 'checking') return 'Checking your sign-in…';
  return status === 'no-answer' ? `No answer from ${provider}` : undefined;
}

export interface RenewResult {
  success: boolean;
  message: string;
}

export interface UserIdentity {
  alias: string;
  name?: string;
  title?: string;
  email?: string;
  profileUrl?: string;
}

export interface UserDetailVM {
  alias: string;
  name: string;
  title?: string;
  team?: string;
  manager?: { alias: string; name?: string };
  email?: string;
  location?: string;
  avatarUrl?: string;
  profileUrl?: string;
  badges?: string[];
  tenure?: string;
  directReports?: number;
  extra?: Record<string, unknown>;
}
