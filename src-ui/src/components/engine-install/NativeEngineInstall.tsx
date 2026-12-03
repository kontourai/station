import { useState } from 'react';
import { recheckACPConnectionRegistry } from '../../hooks/useACPConnections';
import {
  useFreshStatusRead,
  useSystemStatus,
} from '../../hooks/useSystemStatus';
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
  const readStatusFresh = useFreshStatusRead();
  const [looking, setLooking] = useState(false);
  const row = status.data?.externalEngines?.find(
    (engine) => engine.engineId === engineId,
  );
  const missing = Boolean(row?.install);
  // Installed but not starting: the program is found, and its check failed.
  const installedButFailing =
    !missing &&
    row?.detected === true &&
    row.reason === 'missing_prerequisites';
  // Look again for the program, then read the engine's state again. The view
  // says it is looking until this settles, and says the program was not found
  // only if it is still missing after.
  // The status is read from a discovery that begins after the look: the host
  // keeps its last one for up to a minute, which can predate the install.
  const look = () => {
    setLooking(true);
    void recheckACPConnectionRegistry()
      .catch(() => undefined)
      .then(() => readStatusFresh().catch(() => status.refetch()))
      .finally(() => {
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
      lookup={{ looking, checkAgain: look }}
    />
  );
}
