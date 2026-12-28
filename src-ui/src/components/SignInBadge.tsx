import { appSignInWait } from '@kontourai/station-contracts/auth';
import { AuthStatusBadge } from '@kontourai/station-sdk';
import { useAuth } from '../contexts/AuthContext';
import { Button } from './Button';

/**
 * Beside a name. While the App that shows the sign-in has not answered, the
 * name's own place says so, and this only offers to ask it
 * again, to whoever can see to it that it answers.
 */
export function SignInBadge() {
  const { status, provider, checkAgain } = useAuth();
  if (!appSignInWait({ status, provider })) return <AuthStatusBadge expanded />;
  return status === 'no-answer' && checkAgain ? (
    <Button size="sm" variant="ghost" onClick={checkAgain}>
      Try again
    </Button>
  ) : null;
}
