import { useEngineInstallTerminal } from '@kontourai/station-sdk/engine-setup';
import { useEffect } from 'react';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { Button } from '../Button';
import { Dialog } from '../Dialog';
import { EngineInstallTerminal } from '../engine-install/EngineInstallTerminal';
import '../engine-sign-in/EngineAccountSignInSheet.css';

type Scope = NonNullable<ReturnType<typeof useHostRequestAuthorityScope>>;

/**
 * The installer is the Station operator's. The host answers anyone else with no
 * data, and a dialog left open when that begins (the credential changed, the
 * device was revoked) has nothing to show, so it closes instead of staying
 * empty. The engine cards then read as a viewer's: the command, to copy.
 */
function CloseWhenRefused({
  id,
  scope,
  onClose,
}: {
  id: string;
  scope: Scope;
  onClose: () => void;
}) {
  const { query } = useEngineInstallTerminal(id, scope);
  const refused = query.isSuccess && query.data === null;
  useEffect(() => {
    if (refused) onClose();
  }, [refused, onClose]);
  return null;
}

/**
 * Installing an engine from Home (`first-run-06`): the installer's own view,
 * the reason it failed, the next steps and what it printed, in a dialog (the
 * shared phone sheet on a phone) rather than a trip to the engine's page. It is
 * the engine page's installer, not a copy: the same operator-only routes, the
 * same words, the same terminal. It loads on first use, because the terminal
 * behind it is far larger than the Home it opens from. Closing it does not stop
 * an install; Home goes on watching it.
 */
export function HomeInstallDialog({
  engine,
  hostName,
  onClose,
  lookup,
}: {
  engine: { id: string; name: string };
  hostName: string;
  onClose: () => void;
  /**
   * Home looks for the program when an installer exits 0, whether this dialog
   * is open or not, and tells the dialog how that look is going.
   */
  lookup: {
    looking: boolean;
    couldNotCheck?: boolean;
    settingsUnreadable?: boolean;
    checkAgain: () => void;
  };
}) {
  const scope = useHostRequestAuthorityScope();
  return (
    <Dialog
      title={`Install ${engine.name}`}
      subtitle={`Installs on ${hostName}. You sign in once it’s done.`}
      closeLabel={`Close install ${engine.name}`}
      onClose={onClose}
      size="lg"
      // The same phone sheet as the engine sign-in sheets beside it.
      overlayClassName="engine-sign-in-sheet__overlay responsive-sheet"
      footer={<Button onClick={onClose}>Close</Button>}
    >
      {scope ? (
        <CloseWhenRefused id={engine.id} scope={scope} onClose={onClose} />
      ) : null}
      <EngineInstallTerminal
        id={engine.id}
        inDialog
        onChooseAnother={onClose}
        lookup={lookup}
      />
    </Dialog>
  );
}
