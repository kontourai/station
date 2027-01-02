import { useNavigationActions } from '../../contexts/NavigationContext';
import { useDevicePresentation } from '../../hooks/useDevicePresentation';
import { Button } from '../Button';
import { Dialog } from '../Dialog';
import { SIGN_IN_COMMANDS } from '../home/found-engines';
import { hostLabel } from '../host-action/host-action-copy';
import { isAccountSignInEngine } from './account-sign-in-engine';
import { EngineAccountSignInSheet } from './EngineAccountSignInSheet';
import { EngineSignInPanel } from './EngineSignInPanel';

/** Signing in to an engine right where it was refused: a chat, the Inbox, a list. */
export function ChatSignIn({
  engineId,
  engineName,
  messageKept = true,
  onClose,
  onSignedIn,
}: {
  engineId: string;
  engineName: string;
  /** A message waits in the chat this was opened from. */
  messageKept?: boolean;
  onClose: () => void;
  onSignedIn: () => void;
}) {
  const { navigate } = useNavigationActions();
  const hostName = hostLabel(useDevicePresentation());
  if (!isAccountSignInEngine(engineId))
    return (
      <Dialog
        title={`Sign in to ${engineName}`}
        closeLabel={`Close sign in to ${engineName}`}
        onClose={onClose}
        overlayClassName="engine-sign-in-sheet__overlay responsive-sheet"
        footer={
          <>
            {messageKept && (
              <span className="engine-sign-in-sheet__kept">
                Your message is kept.
              </span>
            )}
            <Button onClick={onClose}>Cancel</Button>
          </>
        }
      >
        <EngineSignInPanel connectionId={engineId} onSignedIn={onSignedIn} />
      </Dialog>
    );
  return (
    <EngineAccountSignInSheet
      engineId={engineId}
      engineName={engineName}
      command={SIGN_IN_COMMANDS[engineId]}
      hostName={hostName}
      messageKept={messageKept}
      onClose={onClose}
      // A saved account is signed in on the engine's page, where it is chosen.
      onNamedAccount={() => {
        onClose();
        navigate(`/customize/engines/${engineId}`);
      }}
      onSignedIn={onSignedIn}
    />
  );
}
