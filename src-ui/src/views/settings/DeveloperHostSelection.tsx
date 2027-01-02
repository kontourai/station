import { Field, Input } from '@kontourai/ui/react';
import { useEffect, useId, useState } from 'react';
import { ActionRow } from '../../components/ActionRow';
import { Button } from '../../components/Button';
import { ChoiceMenu } from '../../components/ChoiceMenu';
import { AttachedNotice } from '../../components/state/AttachedNotice';
import { LastingState } from '../../components/state/LastingState';
import {
  type DeveloperHostAction,
  type DeveloperHostChannel,
  type DeveloperHostState,
  developerHost,
  type DeveloperHostSelection as Selection,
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

/** The form a saved choice shows: its own channel and version, otherwise
 * the app's channel with no version. A local checkout keeps the form as is. */
function formFor(
  state: DeveloperHostState,
  previous?: { channel: DeveloperHostChannel; version: string },
) {
  const selection = state.selection;
  if (selection?.source === 'pinned-version')
    return { channel: selection.channel, version: selection.version };
  if (selection?.source === 'channel')
    return { channel: selection.channel, version: '' };
  if (selection?.source === 'local-checkout' && previous) return previous;
  const appChannel: DeveloperHostChannel =
    state.appChannel === 'stable' ? 'stable' : 'nightly';
  return { channel: appChannel, version: '' };
}

const sameSelection = (a: Selection | null, b: Selection | null) =>
  JSON.stringify(a) === JSON.stringify(b);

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
  const [form, setForm] = useState<{
    channel: DeveloperHostChannel;
    version: string;
  }>();

  useEffect(() => {
    let current = true;
    developerHost({ action: 'status' }).then(
      (value) => {
        if (!current) return;
        setState(value);
        if (value) setForm(formFor(value));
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

  if (!state || !form) return null;
  const { channel, version } = form;

  async function run(request: DeveloperHostAction) {
    setBusy(true);
    setError(undefined);
    try {
      const next = await developerHost(request);
      if (next) {
        // Only a confirmed change to the saved choice moves the form. A
        // cancelled dialog returns the same choice and keeps the edits.
        if (!sameSelection(state?.selection ?? null, next.selection))
          setForm(formFor(next, form));
        setState(next);
      }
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
      <LastingState>
        {state.label && (
          <p className="settings__field-hint" role="status">
            {state.label}
          </p>
        )}
      </LastingState>
      <dl className="settings__provenance-list">
        {(
          [
            ['Running host', running?.version ?? 'No local host'],
            ['Host channel', running?.channel ?? 'Not reported'],
            ['App channel', state.appChannel],
            ['Source', running ? SOURCE[running.source] : 'None'],
            ['Supervisor', SUPERVISOR[state.supervisor]],
            [
              'Launcher protocol',
              `Host ${range(running?.launcherProtocol ?? null)} · App ${state.appLauncherProtocol}`,
            ],
            [
              'Client protocol',
              `Host needs ${running?.minClientProtocol ?? 'not reported'} · App speaks ${state.appClientProtocol}`,
            ],
          ] as const
        ).map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <AttachedNotice
        notice={
          error
            ? {
                tone: 'warning',
                text: error,
                onDismiss: () => setError(undefined),
              }
            : null
        }
      >
        <p className="settings__field-hint">
          A different host takes effect when you restart the app.
        </p>
      </AttachedNotice>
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
            <ChoiceMenu<DeveloperHostChannel>
              fieldId={channelId}
              label="Host channel"
              value={channel}
              disabled={busy}
              options={[
                { id: 'stable', label: 'Stable' },
                { id: 'nightly', label: 'Nightly' },
              ]}
              onChange={(next) => setForm({ channel: next, version })}
            />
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
              onChange={(event) =>
                setForm({ channel, version: event.target.value.trim() })
              }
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
