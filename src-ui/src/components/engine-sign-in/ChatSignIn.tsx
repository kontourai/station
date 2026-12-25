import { useNavigationActions } from '../../contexts/NavigationContext';
import { useDevicePresentation } from '../../hooks/useDevicePresentation';
import { SIGN_IN_COMMANDS } from '../home/found-engines';
import { hostLabel } from '../host-action/host-action-copy';
import type { AccountSignInEngine } from './account-sign-in-engine';
import { EngineAccountSignInSheet } from './EngineAccountSignInSheet';

/** Signing in to a chat's engine where the engine refused the message. */
export function ChatSignIn({
  engineId,
  engineName,
  onClose,
  onSignedIn,
}: {
  engineId: AccountSignInEngine;
  engineName: string;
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
      messageKept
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
