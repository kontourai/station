import { useAccountWayOut } from '../hooks/useAccountWayOut';
import { accountInTheWay } from '../lib/account-in-the-way';
import { Button } from './Button';
import { ErrorState } from './state';

export function isAccountIdentityConflict(error: unknown): boolean {
  const kind = accountInTheWay(error);
  return kind !== undefined && kind !== 'someone-else';
}

/** Inside a page that stays open: an account signed in here is in its way. */
export function AccountIdentityConflict({
  apiBase,
  onRecovered,
  cause,
  variant,
}: {
  apiBase: string;
  onRecovered: () => void;
  /** The refusal shown. */
  cause?: unknown;
  variant?: 'compact';
}) {
  const { words, error, pending, signOut } = useAccountWayOut({
    apiBase,
    kind: accountInTheWay(cause) ?? 'signed-in',
    onSignedOut: onRecovered,
  });
  if (!words) return null;
  return (
    <ErrorState
      variant={variant}
      title={words.title}
      description={error ?? words.description}
      action={
        <Button
          variant="primary"
          pending={pending}
          onClick={() => void signOut()}
        >
          Sign out on this device
        </Button>
      }
    />
  );
}
