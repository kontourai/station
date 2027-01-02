/**
 * Starts {@link startPinnedHostStation} for a test in another process (the
 * desktop app's Rust tests, `src-desktop/src/pinned_host.rs`):
 *
 *     node --import tsx src-server/__test-utils__/pinned-host-station-cli.ts <home>
 *
 * Prints one JSON line when it is serving, then obeys one command per line
 * on stdin (`preview-on`, `preview-off`, `devices`, `revoke <device id>`,
 * which revokes as the operator does from the Devices list,
 * `request-pairing`, which opens one pending device pairing request as a
 * phone asking to connect does, `request-login-pairing`, which includes a
 * Tailnet requester, and `requests`, which lists every request
 * with its status), answering each with one JSON line. The first two commands
 * switch the `pinnedLocalHost` setting and keep the names Rust tests send.
 * It stops when stdin closes.
 */
import { createInterface } from 'node:readline';
import { startPinnedHostStation } from './pinned-host-station.js';

const homeDir = process.argv[2];
if (!homeDir) throw new Error('usage: pinned-host-station-cli.ts <home>');

const station = await startPinnedHostStation({ homeDir });
const say = (value: unknown) =>
  process.stdout.write(`${JSON.stringify(value)}\n`);
say({
  event: 'serving',
  plain: station.plain,
  tlsPort: station.pinned.port(),
  pin: station.pinned.pin(),
});

const lines = createInterface({ input: process.stdin });
lines.on('line', async (line) => {
  const command = line.trim();
  if (command === 'preview-off' || command === 'preview-on') {
    await station.setPrivateConnection(command === 'preview-on');
    say({ event: command, tlsPort: station.pinned.port() ?? null });
  } else if (command === 'devices') {
    say({
      event: 'devices',
      devices: station.security.devicePairing
        .listDevices()
        .map((device) => ({ id: device.id, name: device.name })),
      issued: station.issued,
    });
  } else if (command.startsWith('revoke ')) {
    const deviceId = command.slice('revoke '.length);
    station.security.devicePairing.revokeDevice(
      deviceId,
      'operator-credential',
    );
    say({ event: 'revoked', deviceId });
  } else if (
    command === 'request-pairing' ||
    command === 'request-login-pairing'
  ) {
    const request = station.security.devicePairing.requestAccess({
      endpoint: station.plain,
      deviceName: `Phone ${Date.now()}`,
      requesterPosition: 'off-box',
      ...(command === 'request-login-pairing'
        ? {
            source: 'tailnet' as const,
            requester: {
              provider: 'tailscale-serve' as const,
              login: 'collaborator@example.test',
            },
          }
        : { source: 'same-origin' as const }),
    });
    say({
      event: 'pairing-requested',
      requestId: request.requestId,
      matchNumber: request.matchNumber,
    });
  } else if (command === 'requests') {
    say({
      event: 'requests',
      requests: station.security.devicePairing
        .listRequests({ includeDenied: true })
        .map((request) => ({
          requestId: request.requestId,
          status: request.status,
        })),
    });
  } else {
    say({ event: 'unknown-command' });
  }
});
lines.on('close', async () => {
  await station.stop();
  process.exit(0);
});
