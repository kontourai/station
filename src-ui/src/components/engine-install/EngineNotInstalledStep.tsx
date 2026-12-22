import type { ACPEngineInstallRecipe } from '@kontourai/station-contracts/acp';
import {
  createContext,
  type ReactNode,
  useContext,
  useLayoutEffect,
  useState,
} from 'react';
import { useDevicePresentation } from '../../hooks/useDevicePresentation';
import { Button } from '../Button';
import { HostAction } from '../host-action/HostAction';
import './EngineInstallHint.css';
import './EngineInstallTerminal.css';

/**
 * What an Add engine step shows for an engine Station did not find, under a
 * title that already names it: the installer (its primary "Install on {host}",
 * reviewed in a confirm that shows the exact command), the instruction to run
 * it on the host when this device is a paired one, and a "Check again" for an
 * engine installed another way. Used by every engine the same way, whether its
 * program is a catalogue command or a native adapter's.
 *
 * Where Station cannot install the engine, `InstallItYourself` already says to
 * install it and choose Check again, so the "installed it another way" line is
 * not repeated under it (#5881).
 */
export function EngineNotInstalledStep({
  installer,
  recipe,
  onCheckAgain,
  checking = false,
  notice,
}: {
  /** The `EngineInstallTerminal` for this engine, built `named` with `installerFallback`. */
  installer: ReactNode;
  recipe: ACPEngineInstallRecipe | undefined;
  onCheckAgain: () => void;
  checking?: boolean;
  /** Why the last check could not look, when it could not. */
  notice?: string | null;
}) {
  const presentation = useDevicePresentation();
  const [mode, setMode] = useState<InstallStepMode>('offer');
  return (
    <div className="engine-install-step">
      <InstallStepContext.Provider value={setMode}>
        {installer}
      </InstallStepContext.Provider>
      {mode !== 'managed' && (
        <>
          <HostAction
            id="engine-install-command"
            presentation={presentation}
            command={recipe?.command}
          />
          <div className="engine-install-recheck">
            <Button
              variant="secondary"
              disabled={checking}
              onClick={onCheckAgain}
            >
              {checking ? 'Checking…' : 'Check again'}
            </Button>
            {mode === 'manual' ? null : (
              <p className="engine-install-recheck__line">
                Installed it another way? Choose Check again.
              </p>
            )}
          </div>
          {notice ? (
            <p className="editor-help" role="status">
              {notice}
            </p>
          ) : null}
        </>
      )}
    </div>
  );
}

type InstallStepMode = 'offer' | 'manual' | 'managed';
const InstallStepContext = createContext<
  ((mode: InstallStepMode) => void) | null
>(null);

/** The running installer and its lookup own recovery until they leave the step. */
export function useInstallStepMode(mode: InstallStepMode) {
  const setMode = useContext(InstallStepContext);
  useLayoutEffect(() => {
    if (mode === 'offer' || !setMode) return;
    setMode(mode);
    return () => setMode('offer');
  }, [mode, setMode]);
}

/**
 * Where Station cannot run an installer for this engine from here (this device
 * may not run one, or the engine has none): the person installs it themselves
 * and then checks again. On the computer itself the recipe's command is shown;
 * on a paired device the host instruction above carries it.
 */
export function InstallItYourself({
  name,
  recipe,
}: {
  name: string;
  recipe: ACPEngineInstallRecipe | undefined;
}) {
  const presentation = useDevicePresentation();
  useInstallStepMode('manual');
  return (
    <>
      <p className="editor-help">
        Station can't install {name} from here. Install it yourself, then choose
        Check again.
      </p>
      {recipe?.command && presentation?.deviceClass !== 'paired' ? (
        <code className="engine-install-hint__command">{recipe.command}</code>
      ) : null}
    </>
  );
}
