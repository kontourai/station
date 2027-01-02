import { Field } from '@kontourai/ui/react';
import { useId, useState } from 'react';
import {
  type DesktopLifecycleView,
  desktopLifecycle,
  type LifecycleAction,
  type LifecycleMode,
  useHostLifecycle,
} from '../../platform/native/hostLifecycle';
import { usePlatformProfile } from '../../platform/PlatformProfileContext';
import { Button } from '../Button';
import {
  AttachedNotice,
  type AttachedNoticeMessage,
} from '../state/AttachedNotice';
import { Toggle } from '../Toggle';
import '@kontourai/station-sdk/choice-tile.css';
import './LocalStationLifetime.css';

const LIFETIME_LABELS: Record<LifecycleMode, string> = {
  background: 'Keep Station running when you close the app',
  'app-only': 'Only while the app is open',
};

const LIFETIME_NOTES: Record<LifecycleMode, string> = {
  background: 'Agents keep working after you close the window.',
  'app-only': 'Station stops when you quit the app.',
};

/**
 * The one lifetime choice Settings, Updates and local setup share (L3, L4).
 * Background is marked recommended only where the native host offers it;
 * otherwise it stays visible but disabled so a person already in background
 * mode can switch back.
 */
function LifetimeChoice({
  legend,
  value,
  view,
  disabled,
  onChange,
}: {
  legend: string;
  value: LifecycleMode;
  view: DesktopLifecycleView;
  disabled?: boolean;
  onChange: (mode: LifecycleMode) => void;
}) {
  const name = useId();
  return (
    <fieldset className="local-station-lifetime__choices" disabled={disabled}>
      <legend>{legend}</legend>
      {(['background', 'app-only'] as const).map((mode) => (
        <label key={mode} className="choice-tile">
          <input
            type="radio"
            name={name}
            checked={value === mode}
            disabled={mode === 'background' && !view.backgroundOffered}
            aria-describedby={`${name}-${mode}`}
            onChange={() => onChange(mode)}
          />
          <span>
            {LIFETIME_LABELS[mode]}
            {view.backgroundOffered &&
              mode === view.recommended &&
              ' (recommended)'}
            <small id={`${name}-${mode}`}>{LIFETIME_NOTES[mode]}</small>
          </span>
        </label>
      ))}
    </fieldset>
  );
}

function turnsLine(turns: number | null) {
  if (turns === null || turns === 0) return null;
  return turns === 1
    ? '1 agent turn is running. Switching asks before it can interrupt it.'
    : `${turns} agent turns are running. Switching asks before it can interrupt them.`;
}

/**
 * Settings and Updates: switch the local Station this app manages. The
 * native host confirms a switch while turns run, restarts the app to hand
 * over, and never connects the app to a background service on its own.
 * With the device preview off, Updates shows nothing and Settings shows only
 * the preview switch.
 */
export function LocalStationLifetime({
  variant,
}: {
  variant: 'settings' | 'updates';
}) {
  const { isDesktop } = usePlatformProfile();
  const { view, setView } = useHostLifecycle(isDesktop);
  const previewId = useId();
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState<AttachedNoticeMessage | null>(null);
  if (!view || (variant === 'updates' && !view.preview)) return null;

  const run = async (action: LifecycleAction) => {
    if (pending) return;
    setPending(true);
    setNotice(null);
    const before = view.mode;
    try {
      const next = await desktopLifecycle(action);
      if (!next) return;
      setView(next);
      if (action === 'switch-background' || action === 'switch-app-only') {
        // A switch that took effect restarts the app; an unchanged mode
        // means it was cancelled at the confirmation or did not apply.
        setNotice(
          next.mode === before
            ? { tone: 'info', text: 'Nothing changed.' }
            : { tone: 'info', text: 'Station is restarting to switch.' },
        );
      }
    } catch (reason) {
      setNotice({
        tone: 'warning',
        onDismiss: () => setNotice(null),
        text:
          typeof reason === 'string'
            ? reason
            : 'Station could not change how long it runs. Try again.',
      });
    } finally {
      setPending(false);
    }
  };
  const busy = pending || view.recovering;
  const choice = view.backgroundOffered || view.mode === 'background';

  return (
    <div className="local-station-lifetime content-stack">
      {variant === 'settings' && (
        <Field
          htmlFor={previewId}
          label="Background Station preview on this device"
        >
          <Toggle
            id={previewId}
            describedBy={`${previewId}-${notice || (view.preview && view.recovering) ? 'notice' : 'hint'}`}
            checked={view.preview}
            disabled={busy}
            onChange={(enabled) =>
              void run(enabled ? 'enable-preview' : 'disable-preview')
            }
          />
        </Field>
      )}
      <AttachedNotice
        notice={
          view.preview && view.recovering
            ? { tone: 'info', text: 'Station is finishing an earlier switch.' }
            : notice
        }
        id={`${previewId}-notice`}
      >
        <p id={`${previewId}-hint`} className="settings__field-hint">
          Choose whether Station keeps running after you close the app.
        </p>
      </AttachedNotice>
      {view.preview && (
        <>
          {choice ? (
            <LifetimeChoice
              legend="Local Station"
              value={view.mode}
              view={view}
              disabled={busy}
              onChange={(mode) =>
                void run(
                  mode === 'background'
                    ? 'switch-background'
                    : 'switch-app-only',
                )
              }
            />
          ) : (
            <p className="settings__field-hint">
              Station runs only while the app is open.
            </p>
          )}
          {view.reason && <p className="settings__field-hint">{view.reason}</p>}
          {turnsLine(view.activeTurns) && (
            <p className="settings__field-hint">
              {turnsLine(view.activeTurns)}
            </p>
          )}
          {view.agentExplanation && (
            <p className="settings__field-hint">{view.agentExplanation}</p>
          )}
          {view.mode === 'background' && view.serviceRunning !== null && (
            <div>
              <Button
                className="tap-target"
                disabled={busy}
                onClick={() =>
                  void run(
                    view.serviceRunning ? 'stop-station' : 'start-station',
                  )
                }
              >
                {view.serviceRunning ? 'Stop Station' : 'Start Station'}
              </Button>
            </div>
          )}
          {view.agent === 'requires-approval' && (
            <div>
              <Button
                className="tap-target"
                disabled={busy}
                onClick={() => void run('open-login-items')}
              >
                Open login items
              </Button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
