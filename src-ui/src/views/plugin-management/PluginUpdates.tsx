import type {
  PluginUpdatePolicy,
  PluginUpdateView,
} from '@kontourai/station-contracts/plugin';
import { authenticatedFetch } from '@kontourai/station-sdk/client';
import { Field, Select } from '@kontourai/ui/react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useState } from 'react';
import { ActionRow } from '../../components/ActionRow';
import { Button } from '../../components/Button';
import { ResponsiveSurfaceActions } from '../../components/ResponsiveDialogSurface';
import { ErrorState, Skeleton } from '../../components/state';
import { Toggle } from '../../components/Toggle';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useUnsavedGuard } from '../../hooks/useUnsavedGuard';
import { userFacingErrorMessage } from '../../utils/errorText';

type Props = { name: string; onManaged: (name: string | null) => void };
type Scope = NonNullable<ReturnType<typeof useHostRequestAuthorityScope>>;
const defaults: PluginUpdatePolicy = {
  mode: 'inherit',
  channel: 'stable',
  source: '',
  publicKey: '',
  protect: true,
  rehearse: false,
  window: 'idle',
};
export default function PluginUpdates(props: Props) {
  const host = useHostRequestAuthorityScope();
  if (!host) return null;
  return (
    <UpdateSettings
      key={host.authorityKey + props.name}
      {...props}
      host={host}
    />
  );
}

function UpdateSettings({ host, name, onManaged }: Props & { host: Scope }) {
  const client = useQueryClient();
  const prefix = useId();
  const queryKey = ['plugin-update-settings', host.authorityKey, name];
  const [draft, setDraft] = useState<PluginUpdateView>();
  const [confirm, setConfirm] = useState<
    'apply' | 'rollback' | 'forget' | 'save'
  >();
  const { DiscardModal } = useUnsavedGuard(!!draft);
  const request = async (
    body: object,
    signal?: AbortSignal,
  ): Promise<PluginUpdateView> => {
    const response = await authenticatedFetch(
      `${host.apiBase}/api/plugins/${encodeURIComponent(name)}/releases`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        requestScope: host,
        signal,
      },
    );
    const result = await response.json().catch(() => null);
    if (response.status === 404)
      throw new Error(
        'Enable the plugin updates preview on a current personal Station.',
      );
    if (!response.ok || !result?.success)
      throw new Error(result?.error ?? 'Could not read update settings.');
    return result.data;
  };
  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) => request({ action: 'read' }, signal),
    retry: false,
    refetchInterval: draft || confirm ? false : 60000,
  });
  const mutation = useMutation({
    mutationFn: (body: object) => request(body),
    onSuccess: (data) => {
      client.setQueryData(queryKey, data);
      setDraft(undefined);
      void client.invalidateQueries({ queryKey: ['plugins'] });
      void client.invalidateQueries({ queryKey: ['plugin-updates'] });
    },
    onError: () => void query.refetch(),
    onSettled: () => setConfirm(undefined),
  });
  const saved = query.data;
  useEffect(() => {
    onManaged(saved?.policy ? name : null);
    return () => onManaged(null);
  }, [name, saved?.policy, onManaged]);
  if (!saved)
    return query.isError ? (
      <ErrorState
        title="Couldn't load updates"
        description={userFacingErrorMessage(query.error)}
        onRetry={() => void query.refetch()}
        retrying={query.isFetching}
      />
    ) : (
      <Skeleton variant="line" />
    );
  const view = draft ?? saved;
  const policy = view.policy ?? defaults;
  const { mode, channel } = policy;
  const pinned = mode === 'pinned';
  const development = channel === 'development';
  const auto =
    mode === 'automatic' ||
    (mode === 'inherit' && view.defaultMode === 'automatic');
  const busy = mutation.isPending;
  const change = (patch: Partial<PluginUpdatePolicy>) => {
    setDraft({ ...view, policy: { ...policy, ...patch } });
    setConfirm(undefined);
  };
  const send = (action: 'save' | 'apply' | 'rollback' | 'forget' | 'check') =>
    mutation.mutate({
      action,
      revision: view.revision,
      ...(action === 'save' ? { policy, defaultMode: view.defaultMode } : {}),
      ...(action === 'apply' ? { digest: view.candidate?.digest } : {}),
    });
  const choose = (
    label: string,
    value: string,
    options: Record<string, string>,
    update: (value: string) => void,
  ) => (
    <Field label={label} htmlFor={prefix + label.replaceAll(' ', '-')}>
      <Select
        id={prefix + label.replaceAll(' ', '-')}
        className="plugins__setting-input"
        value={value}
        disabled={busy || !!confirm}
        onChange={(event) => update(event.target.value)}
      >
        {Object.entries(options).map(([key, text]) => (
          <option key={key} value={key}>
            {text}
          </option>
        ))}
      </Select>
    </Field>
  );
  const prompt =
    confirm === 'forget'
      ? 'Remove this app’s policy and return to ordinary catalog updates?'
      : confirm === 'rollback'
        ? `Restore ${saved.previous} and pin it? This keeps current data, including changes already made.`
        : confirm === 'apply'
          ? `Install ${view.candidate?.version} with this app’s existing permissions? Station will keep the current data.`
          : 'Allow automatic installs with existing permissions? The default applies to all apps that follow it.';
  return (
    <section className="detail-panel__section" aria-label="Plugin updates">
      <div className="plugins__settings-header">Updates</div>
      <div className="plugins__settings-form">
        <div role="status">
          Installed {saved.version}
          {saved.policy
            ? ` · ${saved.policy.mode === 'pinned' ? 'Pinned' : saved.policy.channel}`
            : ''}
          {saved.message && <p>{saved.message}</p>}
          {saved.checked && (
            <div className="plugins__setting-desc">
              Last checked {new Date(saved.checked).toLocaleString()}
            </div>
          )}
          {saved.rehearsed && (
            <div className="plugins__setting-desc">
              Installed version passed rehearsal{' '}
              {new Date(saved.rehearsed).toLocaleString()}
            </div>
          )}
        </div>
        {!draft && saved.candidate && (
          <div className="plugins__setting-field">
            <strong>Available {saved.candidate.version}</strong>
            <span>{saved.candidate.notes}</span>
            <span className="plugins__setting-desc">
              {saved.candidate.digest.match(/.{1,16}/g)?.map((chunk, i) => (
                <span key={i}>
                  {chunk}
                  <wbr />
                </span>
              ))}
            </span>
          </div>
        )}
        {!draft && !confirm && saved.policy && (
          <ActionRow
            overflowLabel="More update options"
            primary={
              saved.candidate ? (
                <Button disabled={busy} onClick={() => setConfirm('apply')}>
                  Install {saved.candidate.version}
                </Button>
              ) : !pinned ? (
                <Button disabled={busy} onClick={() => send('check')}>
                  Check now
                </Button>
              ) : undefined
            }
            secondary={
              saved.previous ? (
                <Button disabled={busy} onClick={() => setConfirm('rollback')}>
                  Restore {saved.previous}
                </Button>
              ) : undefined
            }
            overflow={
              saved.candidate
                ? [
                    {
                      key: 'check-again',
                      label: 'Check again',
                      disabled: busy,
                      onSelect: () => send('check'),
                    },
                  ]
                : []
            }
          />
        )}
        <details open={draft ? true : undefined}>
          <summary>
            {saved.policy
              ? 'Change update settings'
              : 'Set up updates or pin this version'}
          </summary>
          <div className="plugins__settings-form">
            {choose(
              'Station default',
              view.defaultMode,
              { notify: 'Notify me', automatic: 'Update automatically' },
              (value) =>
                setDraft({
                  ...view,
                  defaultMode: value as PluginUpdateView['defaultMode'],
                }),
            )}
            <div className="plugins__setting-desc">
              Only apps set to follow the Station default will use it.
            </div>
            {choose(
              'This app',
              mode,
              development
                ? { notify: 'Check manually', pinned: 'Pin installed version' }
                : {
                    inherit: 'Follow Station default',
                    notify: 'Notify me',
                    automatic: 'Update automatically',
                    pinned: 'Pin installed version',
                  },
              (value) => change({ mode: value as PluginUpdatePolicy['mode'] }),
            )}
            {!pinned && (
              <>
                {choose(
                  'Release channel',
                  channel,
                  {
                    stable: 'Stable',
                    preview: 'Preview including prereleases',
                    development: 'Development (manual only)',
                  },
                  (value) =>
                    change({
                      channel: value as PluginUpdatePolicy['channel'],
                      ...(value === 'development' ? { mode: 'notify' } : {}),
                    }),
                )}
                <label className="plugins__setting-field">
                  Original installation source
                  <input
                    className="plugins__setting-input"
                    value={policy.source}
                    disabled={busy || !!confirm}
                    onChange={(event) => change({ source: event.target.value })}
                  />
                  <span className="plugins__setting-desc">
                    Enter the original GitHub HTTPS .git URL with its tag or the
                    full folder path.
                  </span>
                </label>
                {development ? (
                  <div>
                    Check the latest default branch or local folder manually.
                    Development builds are unsigned.
                  </div>
                ) : (
                  <label className="plugins__setting-field">
                    Publisher public key
                    <input
                      className="plugins__setting-input"
                      value={policy.publicKey}
                      disabled={busy || !!confirm}
                      onChange={(event) =>
                        change({ publicKey: event.target.value })
                      }
                    />
                    <span className="plugins__setting-desc">
                      Verify the Ed25519 key with the publisher independently.
                      Paste only the base64 public key.
                    </span>
                  </label>
                )}
                {auto &&
                  choose(
                    'When to install',
                    policy.window,
                    {
                      idle: 'When idle',
                      overnight: 'When idle from 1–5 AM (host time)',
                    },
                    (value) =>
                      change({ window: value as PluginUpdatePolicy['window'] }),
                  )}
                {(['protect', 'rehearse'] as const).map((key) => {
                  const label =
                    key === 'protect'
                      ? 'Wait if an automation is due within 30 minutes'
                      : 'Run the app’s offline rehearsal before and after updates';
                  return (
                    <div className="plugins__setting-field" key={key}>
                      <span>{label}</span>
                      <Toggle
                        checked={policy[key]}
                        label={label}
                        disabled={busy || !!confirm}
                        onChange={(value) => change({ [key]: value })}
                        showStateLabel
                      />
                    </div>
                  );
                })}
                <div className="plugins__setting-desc">
                  Rehearsal calls station_update_check with the app’s existing
                  access. Enable only for apps that support it, including Drops
                  0.3.0.
                </div>
              </>
            )}
            {!confirm && (
              <ResponsiveSurfaceActions>
                <Button
                  disabled={busy || (!draft && !!saved.policy)}
                  onClick={() =>
                    auto || view.defaultMode !== saved.defaultMode
                      ? setConfirm('save')
                      : send('save')
                  }
                >
                  Save settings
                </Button>
                {draft ? (
                  <Button
                    disabled={busy}
                    onClick={() => {
                      setDraft(undefined);
                      mutation.reset();
                    }}
                  >
                    Discard changes
                  </Button>
                ) : (
                  saved.policy && (
                    <Button
                      disabled={busy}
                      onClick={() => setConfirm('forget')}
                    >
                      Remove policy
                    </Button>
                  )
                )}
              </ResponsiveSurfaceActions>
            )}
          </div>
        </details>
        {confirm && (
          <div>
            <p>{prompt}</p>
            <ResponsiveSurfaceActions>
              <Button
                variant="primary"
                disabled={busy}
                onClick={() => send(confirm)}
              >
                Confirm {confirm === 'forget' ? 'removal' : confirm}
              </Button>
              <Button disabled={busy} onClick={() => setConfirm(undefined)}>
                Cancel
              </Button>
            </ResponsiveSurfaceActions>
          </div>
        )}
        {busy && <div role="status">Working on updates…</div>}
        {mutation.isError && (
          <ErrorState
            title="Couldn’t finish the update"
            description={userFacingErrorMessage(mutation.error)}
          />
        )}
      </div>
      <DiscardModal />
    </section>
  );
}
