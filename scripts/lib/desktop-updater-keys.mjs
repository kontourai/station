/**
 * The public key each channel's desktop updates are signed with
 * (`config/desktop-updater-keys.json`). Public halves only: they are reviewed
 * source, so the key an app trusts cannot be changed by editing a secret.
 *
 * A `null` key has not been recorded yet. Every release path refuses it, so a
 * Stable build cannot ship with the key Nightly also signs with.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { invokedDirectly } from './module-entry.mjs';
import { parseTauriPublicKey } from './tauri-updater-signature.mjs';

export const DESKTOP_UPDATER_KEYS_FILE = fileURLToPath(
  new URL('../../config/desktop-updater-keys.json', import.meta.url),
);
export const DESKTOP_UPDATER_CHANNELS = Object.freeze(['stable', 'nightly']);

function fail(message) {
  throw new Error(`Invalid desktop updater keys: ${message}`);
}

/** `{ stable, nightly }` public keys: both present, valid and different. */
export function loadDesktopUpdaterKeys(file = DESKTOP_UPDATER_KEYS_FILE) {
  const parsed = JSON.parse(readFileSync(file, 'utf8'));
  if (
    parsed?.schemaVersion !== 1 ||
    Object.keys(parsed.channels ?? {})
      .sort()
      .join() !== 'nightly,stable'
  )
    fail('expected schema 1 with exactly the stable and nightly channels');
  const keys = {};
  const ids = new Set();
  for (const channel of DESKTOP_UPDATER_CHANNELS) {
    const publicKey = parsed.channels[channel]?.publicKey;
    if (publicKey === null)
      fail(
        `the ${channel} public key is not recorded yet; Stable cannot be built until both are`,
      );
    if (typeof publicKey !== 'string' || publicKey.trim() === '')
      fail(`the ${channel} public key is not a string`);
    const { keyId, key } = parseTauriPublicKey(publicKey);
    ids.add(keyId.toString('hex'));
    ids.add(key.export({ format: 'der', type: 'spki' }).toString('hex'));
    keys[channel] = publicKey.trim();
  }
  // One key for both channels would let either channel's signer update both.
  if (ids.size !== DESKTOP_UPDATER_CHANNELS.length * 2)
    fail('stable and nightly must have different keys');
  return keys;
}

if (invokedDirectly(import.meta.url)) {
  const [flag, channel, ...extra] = process.argv.slice(2);
  if (
    flag !== '--print' ||
    !DESKTOP_UPDATER_CHANNELS.includes(channel) ||
    extra.length > 0
  )
    fail('usage: desktop-updater-keys.mjs --print <stable|nightly>');
  process.stdout.write(`${loadDesktopUpdaterKeys()[channel]}\n`);
}
