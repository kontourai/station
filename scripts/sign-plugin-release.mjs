// Run against the clean installable tree at the Git tag, before publishing
// the index on a separate branch. Keep the private key outside that tree.
import { createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { computePluginTreeDigest } from '@kontourai/station-shared/plugin-tree-digest';
import { valid, validRange } from 'semver';

const [directory, tag, compatibleFrom, notes, prior] = process.argv.slice(2);
if (
  !directory ||
  !/^[A-Za-z0-9][A-Za-z0-9.-]{0,99}$/.test(tag ?? '') ||
  !compatibleFrom ||
  !validRange(compatibleFrom) ||
  !notes ||
  notes.length > 2000
)
  throw new Error(
    'Supply package directory, tag, compatible version range, release notes and optional previous index. Pipe an Ed25519 private key on stdin.',
  );
const key = createPrivateKey(readFileSync(0));
if (key.asymmetricKeyType !== 'ed25519') throw new Error('Expected Ed25519.');
const { name: plugin, version } = JSON.parse(
  readFileSync(join(directory, 'plugin.json'), 'utf8'),
);
const digest = computePluginTreeDigest(directory);
if (!digest || !valid(version))
  throw new Error('Unreadable package or invalid version.');
const prefix = 'station-releases/v1\n';
const publicKey = createPublicKey(key);
let releases = [];
if (prior) {
  const { payload, signature } = JSON.parse(readFileSync(prior, 'utf8'));
  const { verify } = await import('node:crypto');
  if (
    !verify(
      null,
      Buffer.from(prefix + payload),
      publicKey,
      Buffer.from(signature, 'base64'),
    )
  )
    throw new Error('Unexpected previous signer.');
  const previous = JSON.parse(payload);
  if (
    previous.plugin !== plugin ||
    previous.releases.some((r) => r.version === version || r.tag === tag)
  )
    throw new Error('Use the same plugin and a new version and tag.');
  releases = previous.releases.slice(0, 63);
}
releases.unshift({
  version,
  tag,
  digest,
  notes,
  compatibleFrom,
  data: 'preserve',
});
const payload = JSON.stringify({
  plugin,
  expires: new Date(Date.now() + 90 * 86400000).toISOString(),
  releases,
});
process.stderr.write(
  'Ed25519 public key ' +
    publicKey.export({ type: 'spki', format: 'der' }).toString('base64') +
    '\n',
);
process.stdout.write(
  JSON.stringify({
    payload,
    signature: sign(null, Buffer.from(prefix + payload), key).toString(
      'base64',
    ),
  }) + '\n',
);
