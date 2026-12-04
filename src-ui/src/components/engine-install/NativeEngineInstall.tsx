import { useRef, useState } from 'react';
import { useEngineRecheck, useSystemStatus } from '../../hooks/useSystemStatus';
import { EngineInstallTerminal } from './EngineInstallTerminal';

/**
 * The install for an engine Station runs through its own adapter (Claude
 * Code, Codex), on the engine's page. It is offered only on a positive miss:
 * the status read carries the engine's `install` recipe only when a completed
 * lookup found its program missing. An engine that is there but will not start
 * is not offered an install; its last installer's output stays reachable.
 *
 * Anyone who is not the Station operator gets nothing from the host (the
 * installer view answers them with no data), so this renders nothing for them.
 */
export function NativeEngineInstall({
  engineId,
  onChecked,
}: {
  engineId: string;
  /** Re-read the connections once Station has looked for the program again. */
  onChecked: () => void;
}) {
  const status = useSystemStatus();
  const recheck = useEngineRecheck();
  const [looking, setLooking] = useState(false);
  // The last look ended without the engine's lookup completing: it is not an
  // answer, so the view says it could not check instead of "not found".
  const [couldNotCheck, setCouldNotCheck] = useState(false);
  // The host could not read its own settings, so the look was never made.
  const [settingsUnreadable, setSettingsUnreadable] = useState(false);
  // One look at a time: a second press while one runs joins it.
  const running = useRef(false);
  const row = status.data?.externalEngines?.find(
    (engine) => engine.engineId === engineId,
  );
  const missing = Boolean(row?.install);
  // Installed but not starting: the program is found, and its check failed.
  const installedButFailing =
    !missing &&
    row?.detected === true &&
    row.reason === 'missing_prerequisites';
  // Look again for the program. The view says it is looking until this
  // settles, and says the program was not found only if the look itself saw it
  // missing: what it saw is what the status shows from then on, so a look that
  // failed or saw nothing leaves the answer unknown, never "missing".
  const look = () => {
    if (running.current) return;
    running.current = true;
    setLooking(true);
    setCouldNotCheck(false);
    setSettingsUnreadable(false);
    void recheck()
      .then(
        (result) => {
          setSettingsUnreadable(
            !result.observed && result.settingsUnreadable === true,
          );
          setCouldNotCheck(
            !result.observed ||
              !result.engines.some((engine) => engine.engineId === engineId),
          );
        },
        () => setCouldNotCheck(true),
      )
      .finally(() => {
        running.current = false;
        setLooking(false);
        onChecked();
      });
  };
  return (
    <EngineInstallTerminal
      id={engineId}
      installNeeded={missing}
      installedButFailing={installedButFailing}
      onFinished={look}
      lookup={{ looking, couldNotCheck, settingsUnreadable, checkAgain: look }}
    />
  );
}
