import {
  createHash,
  createPublicKey,
  type KeyObject,
  randomUUID,
  sign,
  verify,
} from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

export type Identity = { environment: string; key: string };

export const audience =
  'Everyone with current or future access to the source Task';
export const permission = 'One review with Plan line citations and uncertainty';
export const funding =
  'Reviewer authorizes one turn on their own Station account';

export type Invitation = {
  id: string;
  source: Identity;
  reviewer: Identity;
  revision: string;
  digest: string;
  expires: number;
  audience: typeof audience;
  permission: typeof permission;
  funding: typeof funding;
};

export type Packet = { body: string; signature: string };
export type Release = (request: Packet) => Promise<Packet>;

export function digest(text: string) {
  return createHash('sha256').update(text).digest('hex');
}

export function requireText(
  value: unknown,
  max = 256,
): asserts value is string {
  if (typeof value !== 'string' || !value.trim() || value.length > max)
    throw new Error('Invalid review field');
}

export function checkTime(expires: number) {
  if (!Number.isSafeInteger(expires) || expires <= Date.now())
    throw new Error('Review invitation expired');
}

function match(actual: Identity, pinned: Identity) {
  requireText(pinned.environment);
  if (actual.environment !== pinned.environment || actual.key !== pinned.key)
    throw new Error('Review identity mismatch');
}

function publicKey(key: string) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(key)) throw new Error('Invalid review key');
  return createPublicKey({
    format: 'jwk',
    key: { kty: 'OKP', crv: 'Ed25519', x: key },
  });
}

export function checkInvitation(
  invite: Invitation,
  source: Identity,
  reviewer: Identity,
) {
  match(invite.source, source);
  match(invite.reviewer, reviewer);
  publicKey(reviewer.key);
  requireText(invite.revision);
  if (
    source.key === reviewer.key ||
    source.environment === reviewer.environment ||
    invite.permission !== permission ||
    invite.funding !== funding ||
    invite.audience !== audience ||
    typeof invite.id !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
      invite.id,
    ) ||
    !/^[a-f0-9]{64}$/.test(invite.digest)
  )
    throw new Error('Invalid review invitation');
  checkTime(invite.expires);
}

type Kind = 'invite' | 'request' | 'release' | 'reply';

// The pin comes from a separate trusted exchange, never from a received packet.
export function open<T>(packet: Packet, kind: Kind, peer: Identity): T {
  requireText(packet.body, 100_000);
  requireText(packet.signature, 100);
  if (
    !verify(
      null,
      Buffer.from(packet.body),
      publicKey(peer.key),
      Buffer.from(packet.signature, 'base64url'),
    )
  )
    throw new Error('Invalid review signature');
  const [domain, value] = JSON.parse(packet.body);
  if (domain !== `station.task-plan-review/v1/${kind}`)
    throw new Error('Unexpected review message');
  return value;
}

export function signer(key: KeyObject, environment: string) {
  if (key.type !== 'private' || key.asymmetricKeyType !== 'ed25519')
    throw new Error('Use a private Ed25519 review key');
  const identity = {
    environment,
    key: createPublicKey(key).export({ format: 'jwk' }).x!,
  };
  function seal(kind: Kind, value: unknown): Packet {
    const body = JSON.stringify([`station.task-plan-review/v1/${kind}`, value]);
    return {
      body,
      signature: sign(null, Buffer.from(body), key).toString('base64url'),
    };
  }
  return { identity, seal };
}

export async function requestPlan(
  invite: Invitation,
  signRequest: ReturnType<typeof signer>['seal'],
  release: Release,
  purpose: 'preview' | 'dispatch',
) {
  const nonce = randomUUID();
  const deadline = Date.now() + 30_000;
  const answer = await release(
    signRequest('request', { id: invite.id, nonce, purpose, deadline }),
  );
  const grant = open<{
    nonce: string;
    id: string;
    text: string;
    purpose: string;
  }>(answer, 'release', invite.source);
  requireText(grant.text, 12_000);
  checkTime(Math.min(deadline, invite.expires));
  if (
    grant.purpose !== purpose ||
    grant.nonce !== nonce ||
    grant.id !== invite.id ||
    digest(grant.text) !== invite.digest
  )
    throw new Error('Review release does not match request');
  return grant.text;
}

// One private database per operator. Unique inserts also serialize concurrent
// workers and leave ambiguous dispatches reserved across process restarts.
export function journal(db: DatabaseSync, owner: Identity) {
  db.exec(
    'CREATE TABLE IF NOT EXISTS reviews (owner TEXT, id TEXT, slot TEXT, value TEXT NOT NULL, PRIMARY KEY(owner,id,slot))',
  );
  const name = JSON.stringify(owner);
  function load<T>(id: string, slot: string): T | undefined {
    const row = db
      .prepare('SELECT value FROM reviews WHERE owner=? AND id=? AND slot=?')
      .get(name, id, slot);
    return row ? JSON.parse(String(row.value)) : undefined;
  }
  function record(id: string, slot: string, value: unknown) {
    const result = db
      .prepare('INSERT INTO reviews VALUES (?,?,?,?) ON CONFLICT DO NOTHING')
      .run(name, id, slot, JSON.stringify(value));
    return result.changes === 1;
  }
  return { load, record };
}
