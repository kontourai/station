import type { useConnections } from '@kontourai/station-connect';
import { isAuthorityObservation } from '@kontourai/station-contracts/authority-observation';
import { randomCorrelationId } from '@kontourai/station-shared/random-id';
import {
  strictIndexedDbRequest,
  strictIndexedDbTransaction,
} from '@kontourai/station-shared/strict-indexeddb';
import { developerFeatures } from '../hooks/developer-features';
import { deviceSettingsStore } from './device-settings-store';

type Connections = ReturnType<typeof useConnections>;
const storage = {
  database: 'station-remembered-device-v1',
  store: 'device',
  unavailable: () => new Error('Browser storage is unavailable.'),
};
const slot = 'current';
const lifetime = 30 * 24 * 60 * 60 * 1000;
interface Remembered {
  binding: string;
  deviceId: string;
  expires: number;
  key: CryptoKey;
  iv: Uint8Array<ArrayBuffer>;
  ciphertext: ArrayBuffer;
  revision: string;
}
export function deviceBinding(connections: Connections) {
  const active = connections.activeConnection;
  if (
    !active?.environmentId ||
    connections.nativeShell ||
    !globalThis.isSecureContext ||
    location.protocol !== 'https:' ||
    active.url !== location.origin ||
    active.hostOwnedCredential ||
    !developerFeatures(deviceSettingsStore.getSnapshot()).stationRoutes
  )
    return;
  const evidence = connections.captureCredentialEvidence();
  if (
    !evidence ||
    evidence.connectionId !== active.id ||
    evidence.origin !== location.origin ||
    evidence.credentialState !== 'saved' ||
    evidence.brokerRoute ||
    evidence.nativeBrokerRoute
  )
    return;
  const binding = JSON.stringify([
    location.origin,
    active.environmentId,
    active.id,
    evidence.authorityGeneration,
  ]);
  return { binding, environmentId: active.environmentId, evidence };
}

function read() {
  return strictIndexedDbRequest<Remembered>(
    storage,
    'readonly',
    (s) => s.get(slot),
    AbortSignal.timeout(3000),
  );
}

async function forget(record: Remembered) {
  await strictIndexedDbTransaction(
    storage,
    'readwrite',
    (store) => {
      const request = store.get(slot);
      request.onsuccess = () => {
        if (request.result?.revision === record.revision) store.delete(slot);
      };
      return { request, result: () => undefined };
    },
    AbortSignal.timeout(3000),
  );
}

function additionalData(
  record: Pick<Remembered, 'binding' | 'deviceId' | 'expires'>,
) {
  return new TextEncoder().encode(
    JSON.stringify([record.binding, record.deviceId, record.expires]),
  );
}

// Only a Station-confirmed device can be remembered. An operator key can
// answer the same identity probe and must never enter persistent storage.
class StationUnavailable extends Error {}
async function verify(credential: string, environmentId: string) {
  const response = await fetch(`${location.origin}/api/auth/authority`, {
    credentials: 'omit',
    redirect: 'error',
    cache: 'no-store',
    headers: {
      Authorization: `Bearer ${credential}`,
      Accept: 'application/json',
    },
    signal: AbortSignal.timeout(8000),
  }).catch(() => {
    throw new StationUnavailable();
  });
  if (response.status >= 500 || response.status === 429)
    throw new StationUnavailable();
  if (response.status === 401) return null;
  if (!response.ok) throw new Error('Could not verify this device.');
  const result: unknown = await response.json();
  if (
    !isAuthorityObservation(result) ||
    result.environmentId !== environmentId ||
    result.grant.kind !== 'device'
  )
    return null;
  return result.grant.deviceId;
}

export async function isRemembered(binding: string) {
  const record = await read();
  return record?.binding === binding && record.expires > Date.now();
}

export async function rememberDevice(
  connections: Connections,
  enabled: boolean,
) {
  const target = deviceBinding(connections);
  if (!target?.evidence.credential) throw storage.unavailable();
  const { binding, evidence, environmentId } = target;
  const credential = target.evidence.credential;
  if (!enabled) {
    const record = await read();
    if (record?.binding === binding) await forget(record);
    return;
  }
  const deviceId = await verify(credential, environmentId);
  if (!deviceId) throw storage.unavailable();
  const metadata = { binding, deviceId, expires: Date.now() + lifetime };
  const key = await crypto.subtle.generateKey(
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: additionalData(metadata) },
    key,
    new TextEncoder().encode(credential),
  );
  const record = {
    ...metadata,
    key,
    iv,
    ciphertext,
    revision: randomCorrelationId(),
  };
  const current = () =>
    connections.isCredentialEvidenceCurrent(evidence) &&
    deviceBinding(connections)?.binding === binding;
  if (!current()) throw storage.unavailable();
  await strictIndexedDbRequest(
    storage,
    'readwrite',
    (store) => store.put(record, slot),
    AbortSignal.timeout(3000),
  );
  if (!current()) {
    await forget(record);
    throw storage.unavailable();
  }
}

export async function resumeDevice(connections: Connections) {
  const target = deviceBinding(connections);
  if (!target || target.evidence.credential) return;
  const { binding, evidence, environmentId } = target;
  const record = await read();
  if (!record || record.binding !== binding) return;
  if (record.expires <= Date.now()) {
    await forget(record);
    return;
  }
  const bytes = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: record.iv, additionalData: additionalData(record) },
    record.key,
    record.ciphertext,
  );
  const credential = new TextDecoder().decode(bytes);
  if (
    !connections.isCredentialEvidenceCurrent(evidence) ||
    deviceBinding(connections)?.binding !== binding
  )
    return;
  let deviceId: string | null;
  try {
    deviceId = await verify(credential, environmentId);
  } catch (error) {
    if (error instanceof StationUnavailable) return 'unavailable' as const;
    throw error;
  }
  if (!deviceId || deviceId !== record.deviceId) {
    await forget(record);
    return;
  }
  if (
    (await read())?.revision !== record.revision ||
    record.expires <= Date.now() ||
    !connections.isCredentialEvidenceCurrent(evidence) ||
    deviceBinding(connections)?.binding !== binding
  )
    return;
  connections.restoreTabCredential(
    evidence.connectionId,
    environmentId,
    evidence.origin,
    evidence.authorityGeneration,
    credential,
  );
}
