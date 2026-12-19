import { terminalSafeText } from './terminal-safe.js';

type Request = (path: string, init?: RequestInit) => Promise<unknown>;
const endpoint = '/api/system/core-update';
const schedule = `${endpoint}/apply-when-idle`;
function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function version(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[0-9A-Za-z][0-9A-Za-z.+-]{0,127}$/.test(value)
  );
}

function identity(value: unknown) {
  if (!record(value)) return;
  const { instanceId, bootId, sha } = value;
  if (
    typeof instanceId === 'string' &&
    instanceId &&
    typeof bootId === 'string' &&
    bootId &&
    typeof sha === 'string' &&
    sha
  )
    return { instanceId, bootId, sha };
}

async function updateAction(status: Record<string, unknown>, request: Request) {
  const progress = status.serviceUpdate;
  if (!record(progress) || typeof progress.state !== 'string') return;
  if (progress.state === 'staged' && version(progress.version)) {
    const state = await request(`${endpoint}/state`);
    if (!record(state) || state.supported !== true)
      throw new Error(
        'Cannot check scheduled restarts. Check station service status.',
      );
    // Losing the release feed cannot take away the operator's ability to
    // cancel a previously verified restart. New requests still need it.
    if (state.applyWhenIdle === null)
      return releaseReady(status)
        ? ({ kind: 'apply', version: progress.version } as const)
        : undefined;
    const intent = state.applyWhenIdle;
    if (
      !record(intent) ||
      intent.version !== progress.version ||
      typeof intent.requestedAt !== 'string'
    )
      throw new Error('The staged update changed. Check for updates again.');
    return {
      kind: 'cancel',
      version: progress.version,
      requestedAt: intent.requestedAt,
    } as const;
  }
  if (
    [
      'idle',
      'committed',
      'up-to-date',
      'staging-failed',
      'rejected',
      'rolled-back',
      'failed',
    ].includes(progress.state) &&
    releaseReady(status) &&
    status.updateAvailable === true &&
    version(status.latestVersion)
  )
    return { kind: 'stage', version: status.latestVersion } as const;
}

function supportsStaging(status: Record<string, unknown>) {
  return (
    status.installKind === 'archive-service' &&
    status.applyMethod === 'service-update' &&
    status.stagedUpdates === true
  );
}

function releaseReady(status: Record<string, unknown>) {
  return (
    status.selfUpdateUnavailableReason === null &&
    status.releaseCheck === 'verified'
  );
}

function describeStatus(status: Record<string, unknown>) {
  if (
    typeof status.selfUpdateUnavailableReason === 'string' &&
    status.selfUpdateUnavailableReason
  )
    return terminalSafeText(status.selfUpdateUnavailableReason).slice(0, 400);
  if (status.installKind === 'desktop-bundle')
    return 'Update the built-in server with Station Desktop.';
  if (status.installKind === 'source-checkout')
    return 'Use the checkout on this host to update this server.';
  if (status.installKind === 'archive')
    return 'Run station upgrade on this host.';
  if (!supportsStaging(status) || !releaseReady(status))
    return 'No verified staged update method. Check the installation and update policy on this host.';
  const progress = status.serviceUpdate;
  if (!record(progress) || typeof progress.state !== 'string')
    return 'Update progress unavailable.';
  const current = version(status.currentVersion)
    ? status.currentVersion
    : 'Unknown version';
  const latest = version(status.latestVersion)
    ? status.latestVersion
    : 'Unknown release';
  return `Installed ${current}  ·  Latest ${latest}  ·  ${terminalSafeText(progress.state).slice(0, 60)}`;
}

/** The old, bodyless POST restarts immediately. Only use the advertised staged protocol. */
export async function manageServiceUpdates(
  connect: () => Promise<Request>,
  confirm: (question: string) => Promise<boolean>,
  write: (line: string) => void = console.log,
) {
  const request = await connect();
  const status = await request(`${endpoint}?staged=1`);
  if (!record(status)) throw new Error('Invalid server update response.');
  write(describeStatus(status));
  if (!supportsStaging(status)) return;
  const action = await updateAction(status, request);
  if (!action) return;
  const server = identity(status.serverIdentity);
  if (!server)
    throw new Error(
      'Cannot verify this server’s identity. Check station service status.',
    );
  const stage = action.kind === 'stage';
  const name = terminalSafeText(server.instanceId);
  const question =
    action.kind === 'cancel'
      ? `A restart on ${action.version} is scheduled for ${name}. Cancel that restart?`
      : stage
        ? `Download the latest verified release for ${name} (currently ${action.version}) without restarting?`
        : `Restart ${name} on ${action.version} when agent turns finish? This can disconnect other devices.`;
  if (!(await confirm(question))) return;
  // A dialog can outlive the server. Repeat the host proof and compare this
  // boot with the one that advertised support before submitting any change.
  const checked = await connect();
  const current = identity(await checked('/api/system/identity'));
  if (
    !current ||
    current.bootId !== server.bootId ||
    current.instanceId !== server.instanceId ||
    current.sha !== server.sha
  )
    throw new Error('The server changed. Check for updates again.');
  if (action.kind === 'cancel') {
    const state = await checked(`${endpoint}/state`);
    const intent = record(state) && state.applyWhenIdle;
    if (
      !record(intent) ||
      intent.version !== action.version ||
      intent.requestedAt !== action.requestedAt
    )
      throw new Error(
        'The scheduled restart changed. Check for updates again.',
      );
    const result = await checked(schedule, { method: 'DELETE' });
    if (
      !record(result) ||
      result.success !== true ||
      !record(result.state) ||
      result.state.applyWhenIdle !== null
    )
      throw new Error(
        'Could not confirm cancellation. Check station service status.',
      );
    write('Scheduled restart cancelled.');
    return;
  }
  const result = await checked(stage ? endpoint : schedule, {
    method: stage ? 'POST' : 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(
      stage ? { action: 'stage' } : { version: action.version },
    ),
  });
  if (
    !record(result) ||
    result.success !== true ||
    (stage &&
      (!record(result.serviceUpdate) ||
        result.serviceUpdate.intent !== 'stage' ||
        !result.serviceUpdate.requestId))
  )
    throw new Error(
      'The update request was not confirmed. Check station service status.',
    );
  write(
    stage
      ? 'Download requested. Reopen Server updates after download to schedule the restart.'
      : 'Restart when idle requested. Check station service status for the outcome.',
  );
}
