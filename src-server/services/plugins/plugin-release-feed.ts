import { createPublicKey, verify } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import type { PluginUpdatePolicy } from '@kontourai/station-contracts/plugin';
import { gt, major, prerelease, rcompare, satisfies, valid } from 'semver';
import { z } from 'zod';

// Only Station-authored guidance may cross the operator boundary. Filesystem,
// network, validation and plugin exceptions stay private to the host.
export class ReleaseRefusal extends Error {
  constructor(readonly guidance: string) {
    super(guidance);
  }
}

const repository =
  /^https:\/\/github\.com\/([a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+)\.git(?:#[a-zA-Z0-9_.-]+)?$/;
const version = z
  .string()
  .max(80)
  .refine((v) => valid(v) === v);
export const release = z
  .object({
    version,
    digest: z.string().regex(/^sha256:[0-9a-f]{64}$/),
    tag: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9.-]{0,99}$/),
    notes: z.string().max(2000),
  })
  .strict();
const envelope = z
  .object({ payload: z.string(), signature: z.string().max(100) })
  .strict();
const feed = z
  .object({
    plugin: z.string(),
    expires: z.string().datetime(),
    releases: z
      .array(
        release.extend({
          compatibleFrom: z.string().max(128),
          data: z.literal('preserve'),
        }),
      )
      .min(1)
      .max(64),
  })
  .strict();
const limit = 256 * 1024;

export function releaseKey(publicKey: string) {
  try {
    const key = createPublicKey({
      key: Buffer.from(publicKey, 'base64'),
      format: 'der',
      type: 'spki',
    });
    if (
      key.asymmetricKeyType === 'ed25519' &&
      key.export({ format: 'der', type: 'spki' }).toString('base64') ===
        publicKey
    )
      return key;
  } catch {
    /* invalid operator input */
  }
  throw new ReleaseRefusal(
    'Enter the publisher’s Ed25519 public key in base64.',
  );
}

export function selectRelease(
  raw: string,
  name: string,
  current: string,
  policy: PluginUpdatePolicy,
) {
  const { signature, payload } = envelope.parse(JSON.parse(raw));
  if (
    !verify(
      null,
      Buffer.from('station-releases/v1\n' + payload),
      releaseKey(policy.publicKey),
      Buffer.from(signature, 'base64'),
    )
  )
    throw new ReleaseRefusal(
      'Publisher signature failed. Verify the key before updating.',
    );
  const index = feed.parse(JSON.parse(payload));
  if (
    index.plugin !== name ||
    Date.parse(index.expires) <= Date.now() ||
    new Set(index.releases.map((r) => r.version)).size !== index.releases.length
  )
    throw new ReleaseRefusal('Wrong, expired or ambiguous release list.');
  const newer = index.releases
    .filter(
      (r) =>
        gt(r.version, current) &&
        (policy.channel === 'preview' || !prerelease(r.version)),
    )
    .sort((a, b) => rcompare(a.version, b.version));
  const next = newer.find(
    (r) =>
      major(current) === major(r.version) &&
      satisfies(current, r.compatibleFrom, { includePrerelease: true }),
  );
  if (newer.length && !next)
    throw new ReleaseRefusal(
      'The new release needs a compatibility or data migration review.',
    );
  if (next)
    return {
      version: next.version,
      digest: next.digest,
      tag: next.tag,
      notes: next.notes,
    };
}

export function releaseLocation(source: string, name: string) {
  if (isAbsolute(source) && !source.endsWith('.git'))
    return { local: source + '.releases.json' };
  const match = repository.exec(source);
  if (!match || match[1].split('/').some((s) => /^\.{1,2}$/.test(s)))
    throw new ReleaseRefusal(
      'Use the original GitHub HTTPS .git address or installed folder.',
    );
  return {
    url: `https://raw.githubusercontent.com/${match[1]}/station-releases/${name}.json`,
  };
}

export async function readReleaseList(source: string, name: string) {
  const location = releaseLocation(source, name);
  if (location.local) {
    if (!(await lstat(location.local)).isFile())
      throw new ReleaseRefusal('Invalid local release list.');
    const file = await open(
      location.local,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size > limit)
        throw new ReleaseRefusal('Invalid local release list.');
      const buffer = Buffer.alloc(limit + 1);
      const { bytesRead } = await file.read(buffer);
      if (bytesRead !== stat.size)
        throw new ReleaseRefusal('Release list changed. Check again.');
      return buffer.toString('utf8', 0, bytesRead);
    } finally {
      await file.close();
    }
  }
  const response = await fetch(location.url!, {
    signal: AbortSignal.timeout(10000),
    redirect: 'error',
    credentials: 'omit',
  });
  if (!response.ok || !response.body)
    throw new ReleaseRefusal('Publisher release list unavailable.');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) throw new ReleaseRefusal('Release list too large.');
      chunks.push(value);
    }
    return Buffer.concat(chunks).toString('utf8');
  } finally {
    await reader.cancel();
  }
}
