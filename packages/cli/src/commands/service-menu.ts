import { PAIRING_LABELS } from '@kontourai/station-contracts/pairing-copy';
import { assertCommandAvailable } from '../distribution.js';
import { isBundledDistribution } from '../distribution-info.js';
import {
  type DeviceAccessOperatorChannel,
  listPairedDevices,
  revokePairedDevice,
} from './device-access.js';
import {
  localServiceTarget,
  pendingServiceRequests,
  readTerminalAnswer,
  runEnvironmentCommand,
  serviceOperator,
} from './environment.js';
import { runOpenCommand } from './local-browser.js';
import { promptSelect, type SelectOption } from './prompt.js';
import type { ServiceLifecycleArgs } from './service.js';
import { manageServiceUpdates } from './service-updates.js';
import { terminalSafeText } from './terminal-safe.js';

type Select = (
  message: string,
  options: SelectOption<string>[],
) => Promise<string | null>;

export interface ServiceMenuDeps {
  isInteractive: boolean;
  runService: (
    args: string[],
    lifecycle: ServiceLifecycleArgs,
  ) => Promise<unknown>;
  select?: Select;
  read?: typeof readTerminalAnswer;
  runEnvironment?: typeof runEnvironmentCommand;
  open?: typeof runOpenCommand;
  connect?: typeof serviceOperator;
}

const cancel = { value: 'cancel', label: 'Cancel' };

async function pairingRoute(select: Select, read: typeof readTerminalAnswer) {
  const route = await select('How will the device reach this Station?', [
    cancel,
    { value: 'address', label: 'Use an existing HTTPS address' },
    { value: 'tailscale', label: 'Publish privately with Tailscale Serve' },
    { value: 'local', label: 'This computer only' },
  ]);
  if (route === 'local') return [];
  if (route === 'tailscale') return ['--tailscale'];
  if (route !== 'address') return;
  const address = (
    await read('Station HTTPS address (Enter to cancel): ')
  ).trim();
  if (!address) return;
  const url = new URL(address);
  if (url.protocol !== 'https:' || url.origin !== address.replace(/\/$/, ''))
    throw new Error(
      'Enter only the Station HTTPS origin, without a path or credentials.',
    );
  return [`--advertise-url=${url.origin}`];
}

/** A terminal alternative to the tray. Lifecycle calls return the original setup receipt. */
export async function runServiceMenu(
  lifecycle: ServiceLifecycleArgs,
  deps: ServiceMenuDeps,
): Promise<unknown> {
  if (!deps.isInteractive) return deps.runService([], lifecycle);
  const select = deps.select ?? promptSelect;
  const home = lifecycle.baseDir;
  const connect = () => (deps.connect ?? serviceOperator)(home);
  const choices = [
    { value: 'status', label: 'Service status' },
    { value: 'manage', label: 'Manage in browser' },
    { value: 'pair', label: `${PAIRING_LABELS.connectDevice} · QR code` },
    { value: 'requests', label: 'Review access requests' },
    { value: 'devices', label: 'Your devices' },
    { value: 'updates', label: 'Server updates' },
    { value: 'start', label: 'Start installed service' },
    { value: 'stop', label: 'Stop installed service' },
  ];
  if (!isBundledDistribution())
    choices.push(
      { value: 'install', label: 'Install and start the background service' },
      { value: 'uninstall', label: 'Uninstall the service' },
    );
  const action = await select(`Local Station · ${terminalSafeText(home)}`, [
    ...choices,
    cancel,
  ]);
  if (!action || !choices.some((item) => item.value === action)) return;
  const confirm = async (question: string) =>
    (await select(question, [cancel, { value: 'yes', label: 'Confirm' }])) ===
    'yes';
  const environment = (args: string[]) =>
    (deps.runEnvironment ?? runEnvironmentCommand)(args, {
      projectHome: home,
      isInteractive: true,
      readNumber: deps.read,
      confirm,
    });
  switch (action) {
    case 'manage':
      return (deps.open ?? runOpenCommand)(['--manage', `--home=${home}`]);
    case 'pair': {
      const route = await pairingRoute(select, deps.read ?? readTerminalAnswer);
      if (!route) return;
      await environment(['offer', '--require-approval', ...route]);
      console.log(
        'After scanning, run station service and choose Review access requests.',
      );
      return;
    }
    case 'devices':
      return manageDevices(
        { request: await connect(), target: terminalSafeText(home) },
        select,
        confirm,
      );
    case 'requests': {
      const requests = await pendingServiceRequests(home);
      if (!requests.length) {
        console.log('No pending access requests.');
        return;
      }
      const id = await select('Choose a request', [cancel, ...requests]);
      if (!id || id === cancel.value || !requests.some((r) => r.value === id))
        return;
      const decision = await select('Review this request', [
        cancel,
        { value: 'approve', label: 'Approve with matching number' },
        { value: 'deny', label: 'Deny access' },
      ]);
      if (decision === 'approve' || decision === 'deny')
        return environment(['access', decision, id, localServiceTarget(home)]);
      return;
    }
    case 'updates':
      return manageServiceUpdates(connect, confirm);
    case 'stop':
    case 'uninstall':
      if (
        !(await confirm(
          `This will ${action} the local service and disconnect other devices. Continue?`,
        ))
      )
        return;
  }
  assertCommandAvailable('service', [action]);
  return deps.runService([action], lifecycle);
}

async function manageDevices(
  channel: DeviceAccessOperatorChannel,
  select: Select,
  confirm: (question: string) => Promise<boolean>,
) {
  const devices = await listPairedDevices(channel);
  if (!devices.length) {
    console.log('No paired devices.');
    return;
  }
  const selected = await select('Your devices', [
    cancel,
    ...devices.map(({ id, name, kind }) => ({
      value: id,
      label: terminalSafeText(
        `${name} · ${kind ?? 'Device'} · ${id.slice(0, 8)}`,
      ),
    })),
  ]);
  if (!selected || selected === cancel.value) return;
  const device = devices.find(({ id }) => id === selected);
  if (!device) return;
  const action = await select(
    terminalSafeText(`${device.name} · ${device.scope}`),
    [cancel, { value: 'revoke', label: 'Revoke access' }],
  );
  if (action === 'revoke')
    await revokePairedDevice(
      channel,
      device,
      { selector: device.id, force: false },
      confirm,
      console.log,
    );
}
