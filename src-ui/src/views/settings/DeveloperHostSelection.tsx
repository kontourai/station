import { Field, Input, Select } from '@kontourai/ui/react';
import { useEffect, useId, useState } from 'react';
import { ActionRow } from '../../components/ActionRow';
import { Button } from '../../components/Button';
import { ErrorState } from '../../components/state';
import {
  type DeveloperHostAction,
  type DeveloperHostChannel,
  type DeveloperHostState,
  developerHost,
} from '../../platform/native/developerHost';

const SOURCE = {
  'verified-pointer': 'Verified channel pointer',
  'pinned-version': 'Pinned signed version',
  'local-checkout': 'Local checkout (unverified)',
} as const;

const SUPERVISOR = {
  app: 'This app (only while it is open)',
  service: 'Background service',
  none: 'None',
} as const;

function range(value: { min: number; max: number } | null) {
  return value ? `${value.min}–${value.max}` : 'Not reported';
}

/**
 * Developer host selection and diagnostics (#6025, decision L8). Rendered
 * only under Developer tools; the desktop shell keeps its own gate and
 * confirms every change in a native dialog.
 */
export function DeveloperHostSelection() {
  const channelId = useId();
  const versionId = useId();
  const [state, setState] = useState<DeveloperHostState | null>(null);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [channel, setChannel] = useState<DeveloperHostChannel>('nightly');
  const [version, setVersion] = useState('');

  useEffect(() => {
    let current = true;
    developerHost({ action: 'status' }).then(
      (value) => {
        if (current) setState(value);
      },
      // Builds without the managed host have no command: show nothing.
      () => {
        if (current) setState(null);
      },
    );
    return () => {
      current = false;
    };
  }, []);

  if (!state) return null;

  async function run(request: DeveloperHostAction) {
    setBusy(true);
    setError(undefined);
    try {
      const next = await developerHost(request);
      if (next) setState(next);
    } catch (reason) {
      setError(
        typeof reason === 'string'
          ? reason
          : 'Station could not change the developer host.',
      );
    } finally {
      setBusy(false);
    }
  }

  const running = state.running;
  const restart = state.restartRequired ? (
    <Button disabled={busy} onClick={() => run({ action: 'restart' })}>
      Restart to apply
    </Button>
  ) : undefined;
  return (
    <section
      className="settings__experimental-features content-stack"
      aria-labelledby={`${channelId}-heading`}
    >
      <h3 id={`${channelId}-heading`}>Developer host</h3>
      {state.label && (
        <p className="settings__field-hint" role="status">
          {state.label}
        </p>
      )}
      <dl className="settings__update-technical">
        <dt>Running host</dt>
        <dd>{running?.version ?? 'No local host'}</dd>
        <dt>Host channel</dt>
        <dd>{running?.channel ?? 'Not reported'}</dd>
        <dt>App channel</dt>
        <dd>{state.appChannel}</dd>
        <dt>Source</dt>
        <dd>{running ? SOURCE[running.source] : 'None'}</dd>
        <dt>Supervisor</dt>
        <dd>{SUPERVISOR[state.supervisor]}</dd>
        <dt>Launcher protocol</dt>
        <dd>
          Host {range(running?.launcherProtocol ?? null)} · App{' '}
          {state.appLauncherProtocol}
        </dd>
        <dt>Client protocol</dt>
        <dd>
          Host needs {running?.minClientProtocol ?? 'not reported'} · App speaks{' '}
          {state.appClientProtocol}
        </dd>
      </dl>
      {error && (
        <ErrorState
          variant="compact"
          title="Couldn’t change the developer host"
          description={error}
        />
      )}
      {!state.enabled ? (
        <ActionRow
          overflowLabel="More developer host actions"
          primary={
            <Button disabled={busy} onClick={() => run({ action: 'enable' })}>
              Turn on developer host controls
            </Button>
          }
          secondary={restart}
        />
      ) : (
        <>
          <Field label="Host channel" htmlFor={channelId}>
            <Select
              id={channelId}
              value={channel}
              disabled={busy}
              onChange={(event) =>
                setChannel(event.target.value as DeveloperHostChannel)
              }
            >
              <option value="stable">Stable</option>
              <option value="nightly">Nightly</option>
            </Select>
          </Field>
          <Field
            label="Host version"
            htmlFor={versionId}
            hint="Leave empty to follow the channel. A version never updates."
          >
            <Input
              id={versionId}
              value={version}
              disabled={busy}
              spellCheck={false}
              autoComplete="off"
              placeholder={channel === 'stable' ? '0.13.0' : '0.13.0-nightly.5'}
              onChange={(event) => setVersion(event.target.value.trim())}
            />
          </Field>
          <ActionRow
            overflowLabel="More developer host actions"
            primary={
              <Button
                disabled={busy}
                onClick={() =>
                  run(
                    version
                      ? { action: 'version', channel, version }
                      : { action: 'channel', channel },
                  )
                }
              >
                Use this host
              </Button>
            }
            secondary={restart}
            overflow={[
              {
                key: 'local-checkout',
                label: 'Use a local checkout…',
                hint: 'Unverified code. Runs only because you choose it.',
                onSelect: () => void run({ action: 'local-checkout' }),
              },
              {
                key: 'reset',
                label: 'Use the verified host',
                onSelect: () => void run({ action: 'reset' }),
              },
              {
                key: 'disable',
                label: 'Turn off developer host controls',
                onSelect: () => void run({ action: 'disable' }),
              },
            ]}
          />
        </>
      )}
    </section>
  );
}
