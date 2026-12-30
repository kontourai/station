import { SIGN_IN_ELSEWHERE } from '../../utils/chatErrorTranslation';
import { Button } from '../Button';
import './ChatSignInNotice.css';

export interface ResendAfterSignIn {
  label: 'Send again' | 'Continue';
  onClick: () => void;
}

/**
 * The step after a refused sign-in, at the box: for a chat rebuilt from its
 * stored history, which has no card for the refusal.
 */
export function ChatSignInNotice({
  engineName = 'The engine',
  signedInAgain,
  onDismiss,
  mayNotSignIn = false,
  onSignIn,
  resend,
}: {
  engineName?: string;
  signedInAgain: boolean;
  onDismiss: () => void;
  /** This device may not sign engines in: say who can, offer nothing. */
  mayNotSignIn?: boolean;
  onSignIn?: () => void;
  resend?: ResendAfterSignIn;
}) {
  return (
    <div
      role="status"
      className="chat-dock__session-failure chat-sign-in-notice"
    >
      <p>
        {signedInAgain
          ? `Signed in to ${engineName}. Your last message didn’t get an answer yet.`
          : `${engineName}’s sign-in has expired. Your last message didn’t get an answer.${mayNotSignIn ? ` ${SIGN_IN_ELSEWHERE}` : ''}`}
      </p>
      {signedInAgain
        ? resend && (
            <Button size="sm" onClick={resend.onClick}>
              {resend.label}
            </Button>
          )
        : onSignIn &&
          !mayNotSignIn && (
            <Button size="sm" onClick={onSignIn}>
              Sign in
            </Button>
          )}
      <Button size="sm" variant="ghost" onClick={onDismiss}>
        Dismiss
      </Button>
    </div>
  );
}
