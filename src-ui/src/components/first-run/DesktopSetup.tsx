import { useId, useState } from 'react';
import { createPortal } from 'react-dom';
import { navigationStore } from '../../contexts/navigation-store';
import {
  type DesktopSetupState,
  desktopSetup,
} from '../../platform/native/desktopSetup';
import { ActionRow } from '../ActionRow';
import { Button } from '../Button';
import { Dialog } from '../Dialog';
import {
  ArrowRightGlyph,
  CheckGlyph,
  LinkGlyph,
  MonitorGlyph,
} from '../icons/Glyph';
import { StationMarkGlyph } from '../icons/StationMarkGlyph';
import { StationLandscape } from '../StationLandscape';
import { ErrorState } from '../state/ErrorState';
import { Toggle } from '../Toggle';
import './DesktopSetup.css';

interface Props {
  state: DesktopSetupState;
  firstRun: boolean;
  onChange: (state: DesktopSetupState) => void;
  onClose: () => void;
  onConnect: () => void;
}

export function DesktopSetup({
  state,
  firstRun,
  onChange,
  onClose,
  onConnect,
}: Props) {
  const localDetails = useId();
  const connectDetails = useId();
  const previewId = useId();
  const [pending, setPending] = useState<Parameters<typeof desktopSetup>[0]>();
  const busy = pending !== undefined;
  const [error, setError] = useState<string>();
  const ready = state === 'ready';
  const enabled = state !== 'disabled';

  async function run(action: Parameters<typeof desktopSetup>[0]) {
    if (busy) return;
    setPending(action);
    setError(undefined);
    try {
      const result = await desktopSetup(action);
      if (!result) throw new Error();
      onChange(result);
      if (action === 'skip') onClose();
    } catch (reason) {
      // Only the native command's path-free refusals are intended for display.
      setError(
        typeof reason === 'string' ? reason : 'Try again or reopen Station.',
      );
    } finally {
      setPending(undefined);
    }
  }

  const dismiss = () => {
    if (busy) return;
    if (firstRun && !ready) void run('skip');
    else onClose();
  };

  return (
    <>
      {firstRun &&
        createPortal(
          <div className="desktop-setup-sky" aria-hidden="true">
            <StationLandscape />
          </div>,
          document.body,
        )}
      <Dialog
        panelClassName="desktop-setup"
        overlayClassName={
          firstRun ? 'desktop-setup-welcome modal-overlay' : undefined
        }
        initialFocusPolicy="panel"
        eyebrow={
          ready ? (
            <CheckGlyph className="desktop-setup__mark" />
          ) : (
            <StationMarkGlyph className="desktop-setup__mark" />
          )
        }
        title={
          ready
            ? 'Your local Station is ready'
            : firstRun
              ? 'Welcome to Station'
              : 'Add a Station'
        }
        subtitle={
          ready
            ? 'Restart the app to open your local Station.'
            : 'Where would you like to work?'
        }
        dismissOnBackdrop={!firstRun}
        dismissible={!busy}
        onClose={dismiss}
        footer={
          <Button variant="ghost" disabled={busy} onClick={dismiss}>
            {firstRun && !ready ? 'Skip for now' : ready ? 'Later' : 'Close'}
          </Button>
        }
      >
        {error && (
          <ErrorState
            variant="compact"
            title="Setup couldn’t finish"
            description={error}
          />
        )}
        {ready ? (
          <Button
            className="desktop-setup__restart"
            variant="primary"
            disabled={busy}
            onClick={() =>
              navigationStore.runNavigationGuards(() => void run('restart'))
            }
          >
            Restart Station
          </Button>
        ) : (
          <>
            <ActionRow
              className="desktop-setup__choices"
              primaryFirst
              overflowLabel="Setup actions"
              primary={
                enabled && (
                  <Button
                    className="desktop-setup__choice"
                    variant="primary"
                    disabled={busy}
                    aria-label="Set up on this computer"
                    aria-describedby={localDetails}
                    pending={pending === 'install'}
                    pendingLabel="Setting up Station…"
                    onClick={() => void run('install')}
                  >
                    <MonitorGlyph />
                    <span>
                      <strong>Set up on this computer</strong>
                      <span id={localDetails}>
                        Download once, then run Station locally while the app is
                        open.
                      </span>
                    </span>
                    <ArrowRightGlyph />
                  </Button>
                )
              }
              secondary={
                <Button
                  className="desktop-setup__choice"
                  disabled={busy}
                  aria-label="Connect to a Station"
                  aria-describedby={connectDetails}
                  onClick={onConnect}
                >
                  <LinkGlyph />
                  <span>
                    <strong>Connect to a Station</strong>
                    <span id={connectDetails}>
                      via an address, sign-in link or pairing code.
                    </span>
                  </span>
                  <ArrowRightGlyph />
                </Button>
              }
            />
            {!firstRun && (
              <div className="desktop-setup__preview">
                <label htmlFor={previewId}>
                  Local setup preview on this device
                </label>
                <Toggle
                  id={previewId}
                  checked={enabled}
                  disabled={busy}
                  onChange={(checked) =>
                    void run(checked ? 'enable' : 'disable')
                  }
                />
              </div>
            )}
          </>
        )}
      </Dialog>
    </>
  );
}
