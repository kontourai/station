import type {
  DeviceLabAccount,
  DeviceLabCommand,
  DeviceLabProvider,
  DeviceLabView,
} from '@kontourai/station-contracts/mobile-device';
import { getJson, mutateJson } from '@kontourai/station-sdk';
import type { ApiRequestScope } from '@kontourai/station-sdk/client';
import { useMobileDeviceInventoryQuery } from '@kontourai/station-sdk/mobile-devices-query';
import { Select } from '@kontourai/ui/react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { AllowanceMeter } from '../../components/AllowanceMeter';
import { Button } from '../../components/Button';
import { Dialog } from '../../components/Dialog';
import {
  ChartGlyph,
  GlobeGlyph,
  LockGlyph,
  PhoneGlyph,
  SettingsGlyph,
  TimeGlyph,
} from '../../components/icons/Glyph';
import { ConfirmModal } from '../../components/modals/ConfirmModal';
import { Empty, ErrorState } from '../../components/state';
import { openExternalLink } from '../../platform/openExternalLink';
import { DeviceThumbnail } from './DeviceThumbnail';
import './DeviceLab.css';

const providers = {
  local: [
    'Local',
    'Fresh simulator or emulator',
    'Installed simulator name',
    '',
  ],
  simlock: ['Simlock', 'Virtual device reservation', 'Device model', ''],
  browserstack: [
    'BrowserStack',
    'Appium automation',
    'Device model',
    'bs:// app ID',
  ],
  sauce: ['Sauce', 'US West · Appium', 'Device model', 'storage:filename=…'],
  aws: ['AWS', 'US West · remote access', 'Device ARN', 'Project ARN'],
  firebase: [
    'Firebase',
    'Robo test for Android',
    'Model ID/API level',
    'gs:// path to APK',
  ],
} satisfies Record<DeviceLabProvider, string[]>;
const providerIds = Object.keys(providers) as DeviceLabProvider[];
type Slot = DeviceLabView['slots'][number];
type Props = {
  scope: ApiRequestScope;
  projectSlug: string | null;
  onClose: () => void;
};
type Command =
  | DeviceLabCommand
  | {
      kind: 'launch' | 'screen';
      slot: string;
      reservation: string;
      tap?: { x: number; y: number };
    };
type Ask = (title: string, message: string, command: Command) => void;
const errors: Record<string, string> = {
  gateway:
    'Remove existing Simlock accounts before changing the trusted gateway.',
  busy: 'This device is busy. Refresh to see who can claim it.',
  limit:
    'The account limit has been reached. Check the daily minutes or remove unused connections.',
  cleanup:
    'Cleanup is unconfirmed. Check the provider or local tools and retry.',
  start: 'Could not start. Check the selected model, account and device tools.',
  'invalid-request':
    'Check the model, account fields and provider resource IDs.',
  'access-denied':
    'Choose a Project you administer or sign in as the operator.',
};
class LabRequestError extends Error {
  constructor(readonly detail: string) {
    super(detail);
  }
}
function describeLabFailure(reason: unknown) {
  return reason instanceof LabRequestError
    ? reason.detail
    : 'Device lab could not reach this Station. Check your connection and retry.';
}
async function read<T>(response: Response): Promise<T> {
  if (response.status === 404)
    throw new LabRequestError(
      'This host does not offer Device lab. Check feature previews or update Station.',
    );
  const answer = await response.json();
  if (!response.ok || !answer.success)
    throw new LabRequestError(
      errors[answer.code] ??
        'The device request failed. Refresh and check access.',
    );
  return answer.data;
}
export default function DeviceLab({ scope, projectSlug, onClose }: Props) {
  const [project, setProject] = useState(projectSlug ?? '');
  return (
    <Dialog
      title="Device lab"
      closeLabel="Close device lab"
      onClose={onClose}
      size="lg"
    >
      <LabPanel
        key={project}
        scope={scope}
        project={project}
        setProject={setProject}
        onClose={onClose}
      />
    </Dialog>
  );
}
const views = {
  Reservations: TimeGlyph,
  Usage: ChartGlyph,
  Accounts: LockGlyph,
  Providers: SettingsGlyph,
};
function LabPanel({
  scope,
  project,
  setProject,
  onClose,
}: {
  scope: ApiRequestScope;
  project: string;
  setProject: (slug: string) => void;
  onClose: () => void;
}) {
  const inputId = useId();
  const [page, setPage] = useState<keyof typeof views>('Reservations');
  const [confirm, setConfirm] = useState<{
    title: string;
    message: string;
    command: Command;
  } | null>(null);
  const [gateway, setGateway] = useState('');
  const [image, setImage] = useState<{ id: string; value: string } | null>(
    null,
  );
  const url =
    scope.apiBase +
    '/api/mobile-devices/toolchain/lab' +
    (project ? `?projectSlug=${encodeURIComponent(project)}` : '');
  const query = useQuery({
    queryKey: ['device-lab', scope.authorityKey, url],
    queryFn: async ({ signal }) =>
      read<DeviceLabView>(await getJson(url, { requestScope: scope, signal })),
    retry: false,
    refetchInterval: page === 'Reservations' || page === 'Usage' ? 8000 : false,
  });
  const action = useMutation({
    gcTime: 0,
    retry: false,
    mutationFn: async (send: () => Promise<void>) => send(),
    onSettled: () => query.refetch(),
  });
  const send = (command: Command) =>
    action.mutate(async () => {
      const response = await mutateJson(
        url,
        'POST',
        { requestScope: scope, maxResponseBytes: 9 * 1024 * 1024 },
        command,
      );
      if (command.kind === 'screen') {
        const { image } = await read<{ image: string }>(response);
        setImage({ id: command.reservation, value: image });
      } else if (command.kind === 'launch') {
        const { launch } = await read<{ launch: string }>(response);
        await openExternalLink(launch);
      } else {
        await read(response);
        if (command.kind === 'connect') setPage('Reservations');
      }
    });
  const ask: Ask = (title, message, command) =>
    setConfirm({ title, message, command });
  const data = query.data;
  if (query.isError || !data)
    return (
      <div role="status">
        {query.error
          ? describeLabFailure(query.error)
          : 'Reading reservations…'}
        {query.isError && (
          <Button onClick={() => void query.refetch()}>Retry</Button>
        )}
      </div>
    );
  const { enabled, operator, projects, slots } = data;
  return (
    <div className="device-lab">
      <div className="device-lab__row">
        {operator ? (
          <label htmlFor={`${inputId}-Project`}>
            Project
            <Select
              id={`${inputId}-Project`}
              aria-label="Lab Project"
              disabled={action.isPending}
              value={project}
              onChange={(e) => setProject(e.target.value)}
            >
              <option value="">This Station</option>
              {projects.map((p) => (
                <option key={p}>{p}</option>
              ))}
            </Select>
          </label>
        ) : (
          <strong>{project}</strong>
        )}
        <Button size="sm" onClick={() => void query.refetch()}>
          Refresh
        </Button>
      </div>
      <fieldset className="device-lab__tabs" aria-label="Device lab views">
        {(Object.keys(views) as Array<keyof typeof views>).map((view) => {
          if (view === 'Providers' && !operator) return null;
          if (
            view === 'Usage' &&
            page !== 'Usage' &&
            !slots.some((slot) => slot.usage)
          )
            return null;
          const Icon = views[view];
          return (
            <Button
              key={view}
              aria-pressed={page === view}
              variant={page === view ? 'primary' : 'ghost'}
              onClick={() => setPage(view)}
            >
              <Icon />
              {view}
            </Button>
          );
        })}
      </fieldset>
      {action.isError && (
        <ErrorState
          variant="compact"
          title="Device lab could not complete this request"
          description={describeLabFailure(action.error)}
        />
      )}
      {action.isPending && <p role="status">Updating reservations…</p>}
      <fieldset disabled={action.isPending}>
        {page === 'Providers' &&
          operator &&
          providerIds.map((provider) => {
            const active = enabled.includes(provider);
            const cmd: Command = {
              kind: 'policy',
              provider,
              enabled: !active,
              gateway: provider === 'simlock' ? gateway : '',
            };
            return (
              <div
                key={provider}
                className="device-lab__row device-lab__provider"
              >
                {provider === 'local' ? <PhoneGlyph /> : <GlobeGlyph />}
                <div>
                  <strong>{providers[provider][0]}</strong>
                  <small>{providers[provider][1]}</small>
                </div>
                {provider === 'simlock' && !active && (
                  <input
                    aria-label="Simlock gateway URL"
                    placeholder="Trusted HTTPS origin"
                    value={gateway}
                    onChange={(e) => setGateway(e.target.value)}
                  />
                )}
                <Button
                  aria-label={`${active ? 'Disable' : 'Allow'} ${providers[provider][0]}`}
                  onClick={() =>
                    active
                      ? ask(
                          `Disable ${providers[provider][0]}?`,
                          'All reservations on this provider will end. Saved accounts stay on this Station.',
                          cmd,
                        )
                      : send(cmd)
                  }
                >
                  {active ? 'Disable' : 'Allow'}
                </Button>
              </div>
            );
          })}
        {page === 'Accounts' && (
          <AccountForm
            scope={scope}
            project={project}
            data={data}
            send={send}
          />
        )}
        {page === 'Usage' && <Usage slots={slots} />}
        {(page === 'Reservations' || page === 'Accounts') &&
          slots.map((slot) => {
            const mine =
              slot.owner === 'operator' ? operator : slot.granted || operator;
            if (page === 'Accounts' && !mine) return null;
            return (
              <section key={slot.id}>
                <DeviceThumbnail
                  device={{ name: slot.label, platform: slot.platform }}
                >
                  {providers[slot.provider][0]} ·{' '}
                  {slot.platform === 'ios' ? 'iOS' : 'Android'} ·{' '}
                  {slot.owner === 'operator' ? 'Operator' : 'Project'}{' '}
                  {slot.provider === 'local' ? 'pool' : 'account'}
                  <small>
                    {slot.remainingMinutes} min left today · {slot.state}
                    {slot.waiting ? ` · ${slot.waiting} waiting` : ''}
                  </small>
                </DeviceThumbnail>
                {page === 'Accounts' ? (
                  <div className="device-lab__row">
                    {operator && slot.owner === 'operator' && project && (
                      <Button
                        onClick={() => {
                          const cmd: Command = {
                            kind: 'grant',
                            slot: slot.id,
                            enabled: !slot.granted,
                          };
                          if (slot.granted)
                            ask(
                              'Revoke access?',
                              'This ends any reservation held by ' +
                                project +
                                '.',
                              cmd,
                            );
                          else
                            ask(
                              `Share with ${project}?`,
                              slot.provider === 'local'
                                ? 'Project admins can reserve fresh devices on this Station.'
                                : 'Project admins can spend minutes on this operator account. Credentials stay private.',
                              cmd,
                            );
                        }}
                      >
                        {slot.granted ? 'Revoke from ' : 'Share with '}
                        {project}
                      </Button>
                    )}
                    <Button
                      disabled={slot.state !== 'available'}
                      onClick={() =>
                        ask(
                          'Remove this account?',
                          'This removes the configuration and any saved key from this Station.',
                          { kind: 'disconnect', slot: slot.id },
                        )
                      }
                    >
                      Remove
                    </Button>
                  </div>
                ) : (
                  <>
                    <Reservation
                      slot={slot}
                      enabled={enabled.includes(slot.provider)}
                      send={send}
                      ask={ask}
                      onClose={onClose}
                    />
                    {image &&
                      image.id === slot.reservation?.id &&
                      slot.state === 'active' && (
                        <button
                          className="device-lab__screen"
                          type="button"
                          aria-label="Tap remote screen"
                          onClick={(e) => {
                            const img = e.currentTarget.querySelector('img');
                            if (!img || !e.detail) return;
                            const rect = img.getBoundingClientRect();
                            send({
                              kind: 'screen',
                              slot: slot.id,
                              reservation: image.id,
                              tap: {
                                x: (e.clientX - rect.left) / rect.width,
                                y: (e.clientY - rect.top) / rect.height,
                              },
                            });
                          }}
                        >
                          <img
                            alt="Remote device screenshot"
                            src={`data:image/png;base64,${image.value}`}
                          />
                        </button>
                      )}
                  </>
                )}
              </section>
            );
          })}
        {page === 'Reservations' && !slots.length && (
          <Empty
            variant="prominent"
            icon={<PhoneGlyph />}
            label="No reservations yet"
            action={
              operator && !enabled.length ? (
                <Button onClick={() => setPage('Providers')}>
                  Allow a provider
                </Button>
              ) : enabled.length ? (
                <Button onClick={() => setPage('Accounts')}>
                  Set up an account
                </Button>
              ) : undefined
            }
            description={
              !operator && !enabled.length
                ? 'The operator can allow a provider for this Project.'
                : undefined
            }
          />
        )}
      </fieldset>
      {confirm && (
        <ConfirmModal
          isOpen
          title={confirm.title}
          message={confirm.message}
          confirmLabel={
            confirm.command.kind === 'reserve'
              ? 'Reserve and charge'
              : 'Confirm'
          }
          onCancel={() => setConfirm(null)}
          onConfirm={() => {
            send(confirm.command);
            setConfirm(null);
          }}
        />
      )}
    </div>
  );
}
function Usage({ slots }: { slots: Slot[] }) {
  return (
    <>
      <div>
        <strong>Minutes requested today</strong>
        <small>Resets at midnight UTC. Provider charges may differ.</small>
      </div>
      {!slots.length && <small>No connected accounts or pools.</small>}
      {slots.map(
        ({ id, label, platform, provider, usage, remainingMinutes }) => {
          if (!usage)
            return <small key={id}>{label} · Usage unavailable</small>;
          const left = `${remainingMinutes} of ${usage.dailyMinutes} min left`;
          const other =
            usage.dailyMinutes -
            remainingMinutes -
            usage.projects.reduce((sum, row) => sum + row.minutes, 0);
          return (
            <section key={id} aria-label={label}>
              <DeviceThumbnail device={{ name: label, platform }}>
                {providers[provider][0]} · {left}
              </DeviceThumbnail>
              <AllowanceMeter
                label={label}
                leftText={left}
                left={(100 * remainingMinutes) / usage.dailyMinutes}
              />
              {usage.projects.map(({ slug, minutes }) => (
                <div className="device-lab__row" key={slug}>
                  <span>{slug}</span>
                  <strong>{minutes} min</strong>
                </div>
              ))}
              {other > 0 && (
                <div className="device-lab__row">
                  <span>Other usage</span>
                  <strong>{other} min</strong>
                </div>
              )}
            </section>
          );
        },
      )}
    </>
  );
}

function Reservation({
  slot,
  enabled,
  send,
  ask,
  onClose,
}: {
  slot: Slot;
  enabled: boolean;
  send: (cmd: Command) => void;
  ask: Ask;
  onClose: () => void;
}) {
  const [minutes, setMinutes] = useState(slot.remainingMinutes < 15 ? 5 : 15);
  const { id, provider, position, reservation: r } = slot;
  const local = provider === 'local';
  if (r) {
    const view = () => {
      if (slot.state === 'blocked' && !local && slot.allowReconcile)
        return (
          <Button
            onClick={() =>
              ask(
                'Confirm provider cleanup?',
                'Only confirm after verifying in the provider console that the session has ended and billing has stopped.',
                { kind: 'reconcile', slot: id, reservation: r.id },
              )
            }
          >
            I verified cleanup
          </Button>
        );
      if (slot.state !== 'active') return null;
      if (local) return <Button onClick={onClose}>View devices</Button>;
      if (provider === 'aws' && r.status === 'RUNNING')
        return (
          <Button
            onClick={() =>
              send({ kind: 'launch', slot: id, reservation: r.id })
            }
          >
            Open AWS device
          </Button>
        );
      if (provider === 'sauce' || provider === 'browserstack')
        return (
          <Button
            onClick={() =>
              send({ kind: 'screen', slot: id, reservation: r.id })
            }
          >
            Refresh screen
          </Button>
        );
      return null;
    };
    return (
      <div className="device-lab__row">
        {slot.state === 'active' && (
          <small>
            {r.status ?? 'Reserved'} · until{' '}
            {new Date(r.expiresAt).toLocaleTimeString()}
            {r.deviceName
              ? ` · ${r.deviceName.replace('station_lab_', 'Lab ')}`
              : ''}
          </small>
        )}
        {view()}
        <Button
          disabled={slot.state === 'starting' || slot.state === 'cleaning'}
          onClick={() =>
            ask(
              `Return ${slot.label}?`,
              local
                ? 'The disposable device and its data will be deleted.'
                : 'The provider session or test will end.',
              { kind: 'return', slot: id, reservation: r.id },
            )
          }
        >
          {slot.state === 'blocked' ? 'Retry cleanup' : 'Return device'}
        </Button>
      </div>
    );
  }
  if (!enabled) return <small>Provider disabled</small>;
  if (!slot.granted && slot.owner === 'project')
    return <small>Select its Project to reserve.</small>;
  if (!slot.granted)
    return <small>Select a Project and share access in Accounts.</small>;
  const ready = slot.state === 'available' && (!slot.waiting || position === 1);
  return (
    <div className="device-lab__row">
      {ready && (
        <>
          <Select
            aria-label={`Reserve ${slot.label} for`}
            value={minutes}
            onChange={(e) => setMinutes(Number(e.target.value))}
          >
            {[5, 15, 30, 60].map((n) => (
              <option key={n} value={n}>
                {n} min
              </option>
            ))}
          </Select>
          <Button
            variant="primary"
            disabled={minutes > slot.remainingMinutes}
            onClick={() => {
              const cmd: Command = {
                kind: 'reserve',
                slot: id,
                minutes,
                confirmCharge: !local,
              };
              if (local) send(cmd);
              else
                ask(
                  `Reserve ${slot.label}?`,
                  providers[provider][1] +
                    ' · ' +
                    minutes +
                    ' minutes on the ' +
                    slot.owner +
                    ' account. Provider charges may apply.',
                  cmd,
                );
            }}
          >
            Reserve
          </Button>
        </>
      )}
      {!!position && <small>Queue position {position}</small>}
      {(!ready || !!position) && (
        <Button
          onClick={() => send({ kind: position ? 'leave' : 'queue', slot: id })}
        >
          {position ? 'Leave queue' : 'Join queue'}
        </Button>
      )}
    </div>
  );
}
function AccountForm({
  scope,
  project,
  data,
  send,
}: {
  scope: ApiRequestScope;
  project: string;
  data: DeviceLabView;
  send: (cmd: Command) => void;
}) {
  const inputId = useId();
  const choices = data.enabled.filter((p) => p !== 'local' || data.operator);
  const [selected, select] = useState<DeviceLabProvider>();
  const provider =
    selected && choices.includes(selected) ? selected : choices[0];
  const [ios, setIos] = useState(true);
  const inventory = useMobileDeviceInventoryQuery(
    scope,
    undefined,
    project || null,
    'local',
  );
  if (!provider)
    return (
      <p>
        {data.operator
          ? 'Allow a provider first.'
          : 'Ask the operator to allow an integration.'}
      </p>
    );
  const local = provider === 'local';
  const cloud = !local && provider !== 'simlock';
  const platform = provider === 'firebase' || !ios ? 'android' : 'ios';
  const [name, detail, model, app] = providers[provider];
  return (
    <form
      key={provider}
      autoComplete="off"
      onSubmit={(e) => {
        e.preventDefault();
        const form = new FormData(e.currentTarget);
        const value = (field: string) => String(form.get(field) ?? '').trim();
        const account: DeviceLabAccount = {
          provider,
          platform,
          label: value('label'),
          username: value('username'),
          secret: value('secret'),
          model: local && platform === 'android' ? 'Android' : value('model'),
          app: value('app'),
          dailyMinutes: Number(value('minutes')),
        };
        send({
          kind: 'connect',
          owner: value('owner') === 'project' ? 'project' : 'operator',
          account,
        });
        const password = e.currentTarget.elements.namedItem('secret');
        if (password instanceof HTMLInputElement) password.value = '';
      }}
    >
      <label htmlFor={`${inputId}-Provider`}>
        Provider
        <Select
          id={`${inputId}-Provider`}
          value={provider}
          onChange={(e) => select(e.target.value as DeviceLabProvider)}
        >
          {choices.map((p) => (
            <option key={p} value={p}>
              {providers[p][0]}
            </option>
          ))}
        </Select>
      </label>
      <label htmlFor={`${inputId}-Account-owner`}>
        Account owner
        <Select
          id={`${inputId}-Account-owner`}
          name="owner"
          defaultValue={local || !project ? 'operator' : 'project'}
        >
          {data.operator && <option value="operator">Operator</option>}
          {!local && project && <option value="project">{project}</option>}
        </Select>
      </label>
      <label>
        Display name
        <input name="label" required placeholder={name} maxLength={80} />
      </label>
      <label htmlFor={`${inputId}-Platform`}>
        Platform
        <Select
          id={`${inputId}-Platform`}
          value={platform}
          onChange={(e) => setIos(e.target.value === 'ios')}
        >
          {provider !== 'firebase' && <option value="ios">iOS</option>}
          <option value="android">Android</option>
        </Select>
      </label>
      {local ? (
        platform === 'ios' ? (
          <label htmlFor={`${inputId}-Model`}>
            Model
            <Select id={`${inputId}-Model`} name="model" required>
              <option value="">Choose a simulator</option>
              {inventory.data?.devices
                .filter(
                  (d) =>
                    d.platform === 'ios' && !d.name.startsWith('station_lab_'),
                )
                .map((d) => (
                  <option key={d.deviceId} value={d.deviceId}>
                    {d.name} · {d.runtime}
                  </option>
                ))}
            </Select>
          </label>
        ) : (
          <small>Uses the newest installed Android system image.</small>
        )
      ) : (
        <label>
          {model}
          <input name="model" required />
        </label>
      )}
      {cloud && (
        <label>
          {app}
          <input name="app" required />
        </label>
      )}
      {cloud && (
        <label>
          {provider === 'aws'
            ? 'Access key ID'
            : provider === 'firebase'
              ? 'Firebase project ID'
              : 'Username'}
          <input name="username" required />
        </label>
      )}
      {!local && (
        <label>
          {provider === 'aws'
            ? 'Secret access key'
            : provider === 'firebase'
              ? 'OAuth access token'
              : provider === 'simlock'
                ? 'Agent token'
                : 'Access key'}
          <input
            name="secret"
            type="password"
            autoComplete="new-password"
            required
          />
        </label>
      )}
      <label>
        Daily minutes
        <input
          name="minutes"
          type="number"
          min={5}
          max={1440}
          defaultValue={60}
          required
        />
      </label>
      <small>
        {local
          ? 'Fresh storage each time. Returns after five idle minutes.'
          : detail +
            ' · Credentials stay on this Station. Saving starts nothing.'}
      </small>
      <Button variant="primary" type="submit">
        {local ? 'Create pool' : 'Save account'}
      </Button>
    </form>
  );
}
