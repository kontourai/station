import type { DesktopUpdateState } from '@kontourai/station-contracts/desktop-update';
import { useEffect, useRef, useState } from 'react';
import { downloadDesktopUpdate } from '../../platform/native/desktopUpdate';
import type { ManagedUpdateView } from '../../platform/native/managedUpdate';
import { Button } from '../Button';
import { DesktopUpdateRestartDialog } from '../desktop-update/DesktopUpdateRestartDialog';
import { ErrorState } from '../state';

// The row is keyed to one server snapshot. Only carry a click across
// download progress for the same app offer. Native owns both installs.
export function UpdateAll({
  app,
  server,
  isCurrent,
}: {
  app: DesktopUpdateState;
  server: ManagedUpdateView;
  isCurrent: () => boolean;
}) {
  const [selected, select] = useState<{
    version: string;
    sequence: number;
  } | null>(null);
  const [failed, setFailed] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const phase = app.phase;
  const version = 'version' in phase ? phase.version : null;
  useEffect(() => {
    if (
      selected &&
      (version !== selected.version ||
        (app.sequence > selected.sequence && app.error?.context === 'download'))
    )
      select(null);
  }, [version, selected, app.sequence, app.error]);
  const installing = phase.status === 'installing';
  const confirming =
    !!selected &&
    selected.version === version &&
    (phase.status === 'ready' || installing);
  const downloading = phase.status === 'downloading';
  const begin = () => {
    if (!isCurrent() || !version || downloading || installing) return;
    setFailed(false);
    select({ version, sequence: app.sequence });
    if (phase.status === 'available') {
      void downloadDesktopUpdate().catch(() => {
        select(null);
        setFailed(true);
      });
    }
  };
  return (
    <div className="content-stack">
      <p className="settings__field-hint" role="status">
        {downloading
          ? 'Downloading the app first. '
          : 'The app updates first. '}
        After you confirm, Station restarts the app and applies the same server
        update when idle.
      </p>
      <div>
        <Button
          className="tap-target"
          ref={button}
          variant="primary"
          pending={downloading || installing}
          pendingLabel={installing ? 'Installing app…' : 'Downloading app…'}
          onClick={begin}
        >
          Update all
        </Button>
      </div>
      {failed && (
        <ErrorState
          variant="compact"
          title="Station couldn’t start the app download. Try again."
        />
      )}
      {confirming && (
        <DesktopUpdateRestartDialog
          state={app}
          updateAll={{ serverSequence: server.sequence, isCurrent }}
          onClose={() => select(null)}
          returnFocusTarget={button.current}
        />
      )}
    </div>
  );
}
