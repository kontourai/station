/**
 * Starts {@link startPinnedHostStation} for a test in another process (the
 * desktop app's Rust tests, `src-desktop/src/pinned_host.rs`):
 *
 *     node --import tsx src-server/__test-utils__/pinned-host-station-cli.ts <home>
 *
 * Prints one JSON line when it is serving, then obeys one command per line
 * on stdin (`preview-on`, `preview-off`, `devices`), answering each with one
 * JSON line. The first two switch the `pinnedLocalHost` setting; they keep
 * the names the Rust tests send from when it was a Feature Preview. It stops when stdin closes.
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
  } else {
    say({ event: 'unknown-command' });
  }
});
lines.on('close', async () => {
  await station.stop();
  process.exit(0);
});
