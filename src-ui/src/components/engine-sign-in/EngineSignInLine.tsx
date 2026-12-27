import { SIGN_IN_ELSEWHERE } from '../../utils/chatErrorTranslation';
import { EngineSignInButton } from './EngineSignInButton';
import { useMayNotSignIn } from './useMayNotSignIn';

/**
 * The one sentence for an engine that is waiting for a sign-in, with the way to
 * do it: under a box that would start on it, and where it is chosen in Settings.
 */
export function EngineSignInLine({
  engineId,
  engineName,
  messageKept,
}: {
  engineId: string;
  engineName: string;
  /** The person has written something here, and it stays while they sign in. */
  messageKept?: boolean;
}) {
  if (useMayNotSignIn(engineId, true))
    return (
      <>
        {engineName} needs a sign-in. {SIGN_IN_ELSEWHERE}
      </>
    );
  return (
    <>
      {engineName} needs you to sign in.{' '}
      <EngineSignInButton
        engineId={engineId}
        engineName={engineName}
        messageKept={messageKept}
        variant="ghost"
        tone="link"
      />
    </>
  );
}
