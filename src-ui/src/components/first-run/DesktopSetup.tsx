import { useId, useState } from 'react';
import { navigationStore } from '../../contexts/navigation-store';
import { useMobileVisualViewport } from '../../hooks/useMobileVisualViewport';
import { useLocale } from '../../i18n/LocaleContext';
import {
  type DesktopSetupState,
  desktopSetup,
} from '../../platform/native/desktopSetup';
import type { LocalServiceOffer } from '../../platform/native/localServiceOffer';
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
  /** False when this app cannot install a local host; only the running
   * Station and remote connections are offered then. */
  localSetup?: boolean;
  /** The Station already running on this computer, when the shell found one. */
  localService?: LocalServiceOffer | null;
  /** Connects to it; rejects with a person-readable reason. */
  onUseLocalService?: () => Promise<void>;
}

type Pending = Parameters<typeof desktopSetup>[0] | 'use-local-service';

export function DesktopSetup({
  state,
  firstRun,
  onChange,
  onClose,
  onConnect,
  localSetup = true,
  localService,
  onUseLocalService,
}: Props) {
  const locale = useLocale();
  const viewport = useMobileVisualViewport();
  const localDetails = useId();
  const serviceDetails = useId();
  const connectDetails = useId();
  const previewId = useId();
  const [pending, setPending] = useState<Pending>();
  const busy = pending !== undefined;
  const [error, setError] = useState<string>();
  const ready = state === 'ready';
  const enabled = localSetup && state !== 'disabled';
  // A Station already owns this computer's home: offer it instead of a
  // second local host.
  const running =
    onUseLocalService &&
    (localService?.state === 'available' ||
      localService?.state === 'connected');
  const Mark = ready ? CheckGlyph : StationMarkGlyph;
  const title = ready
    ? 'Your local Station is ready'
    : firstRun
      ? 'Welcome to Station'
      : 'Add a Station';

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

  async function connectRunning() {
    if (busy || !onUseLocalService) return;
    setPending('use-local-service');
    setError(undefined);
    try {
      await onUseLocalService();
    } catch (reason) {
      setError(
        typeof reason === 'string' ? reason : 'Try again or reopen Station.',
      );
    } finally {
      setPending(undefined);
    }
  }

  const dismiss = () => {
    if (busy) return;
    // Without local setup there is no saved choice to record.
    if (firstRun && !ready && localSetup) void run('skip');
    else onClose();
  };

  return (
    <Dialog
      backdropArt={firstRun && <StationLandscape />}
      panelClassName={
        viewport.height <= 700
          ? 'desktop-setup desktop-setup--short'
          : 'desktop-setup'
      }
      overlayClassName={
        firstRun ? 'desktop-setup-welcome modal-overlay' : undefined
      }
      initialFocusPolicy="panel"
      title={
        <>
          <Mark className="desktop-setup__mark" />
          {title}
        </>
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
          title={
            pending === 'use-local-service' || running
              ? 'Station couldn’t connect'
              : 'Setup couldn’t finish'
          }
          description={error}
        />
      )}
      {ready ? (
        <Button
          {...locale.textProps}
          className="desktop-setup__restart"
          variant="primary"
          disabled={busy}
          onClick={() =>
            navigationStore.runNavigationGuards(() => void run('restart'))
          }
        >
          {locale.ui('Restart Station')}
        </Button>
      ) : (
        <>
          <ActionRow
            className="desktop-setup__choices"
            primaryFirst
            overflowLabel="Setup actions"
            primary={
              running ? (
                <Button
                  {...locale.textProps}
                  className="desktop-setup__choice"
                  variant="primary"
                  disabled={busy}
                  aria-label={locale.ui(
                    'Use the Station already running on this computer',
                  )}
                  aria-describedby={serviceDetails}
                  pending={pending === 'use-local-service'}
                  pendingLabel="Connecting…"
                  onClick={() => void connectRunning()}
                >
                  <MonitorGlyph />
                  <span>
                    <strong {...locale.textProps}>
                      {locale.ui(
                        'Use the Station already running on this computer',
                      )}
                    </strong>
                    <span {...locale.textProps} id={serviceDetails}>
                      {locale.ui(
                        'No address or code needed. It keeps running when you close the app.',
                      )}
                    </span>
                  </span>
                  <ArrowRightGlyph />
                </Button>
              ) : (
                enabled && (
                  <Button
                    {...locale.textProps}
                    className="desktop-setup__choice"
                    variant="primary"
                    disabled={busy}
                    aria-label={locale.ui('Set up on this computer')}
                    aria-describedby={localDetails}
                    pending={pending === 'install'}
                    pendingLabel="Setting up Station…"
                    onClick={() => void run('install')}
                  >
                    <MonitorGlyph />
                    <span>
                      <strong {...locale.textProps}>
                        {locale.ui('Set up on this computer')}
                      </strong>
                      <span {...locale.textProps} id={localDetails}>
                        {locale.ui(
                          'Download once, then run Station locally while the app is open.',
                        )}
                      </span>
                    </span>
                    <ArrowRightGlyph />
                  </Button>
                )
              )
            }
            secondary={
              <Button
                {...locale.textProps}
                className="desktop-setup__choice"
                disabled={busy}
                aria-label={locale.ui('Connect to a Station')}
                aria-describedby={connectDetails}
                onClick={onConnect}
              >
                <LinkGlyph />
                <span>
                  <strong {...locale.textProps}>
                    {locale.ui('Connect to a Station')}
                  </strong>
                  <span {...locale.textProps} id={connectDetails}>
                    {locale.ui('via an address, sign-in link or pairing code.')}
                  </span>
                </span>
                <ArrowRightGlyph />
              </Button>
            }
          />
          {!firstRun && localSetup && !running && (
            <div className="desktop-setup__preview">
              <label {...locale.textProps} htmlFor={previewId}>
                {locale.ui('Local setup preview on this device')}
              </label>
              <Toggle
                id={previewId}
                checked={enabled}
                disabled={busy}
                onChange={(checked) => void run(checked ? 'enable' : 'disable')}
              />
            </div>
          )}
        </>
      )}
    </Dialog>
  );
}
