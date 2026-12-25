import { useNavigationActions } from '../../contexts/NavigationContext';
import { useDevicePresentation } from '../../hooks/useDevicePresentation';
import { SIGN_IN_COMMANDS } from '../home/found-engines';
import { hostLabel } from '../host-action/host-action-copy';
import type { AccountSignInEngine } from './account-sign-in-engine';
import { EngineAccountSignInSheet } from './EngineAccountSignInSheet';

/** Signing in to an engine right where it was refused: a chat, the Inbox, a list. */
export function ChatSignIn({
  engineId,
  engineName,
  messageKept = true,
  onClose,
  onSignedIn,
}: {
  engineId: AccountSignInEngine;
  engineName: string;
  /** A message waits in the chat this was opened from. */
  messageKept?: boolean;
  onClose: () => void;
  onSignedIn: () => void;
}) {
  const { navigate } = useNavigationActions();
  return (
    <EngineAccountSignInSheet
      engineId={engineId}
      engineName={engineName}
      command={SIGN_IN_COMMANDS[engineId]}
      hostName={hostLabel(useDevicePresentation())}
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
