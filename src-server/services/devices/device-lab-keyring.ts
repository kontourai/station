import { createHash } from 'node:crypto';

export async function labKey(home: string, id: string) {
  const { AsyncEntry } = await import('@napi-rs/keyring');
  const namespace = createHash('sha256').update(home).digest('hex');
  const entry = new AsyncEntry(
    'io.kontourai.station.device-lab',
    `${namespace}.${id}`,
    { linux: { store: 'secret-service' } },
  );
  return {
    read: () => entry.getPassword(AbortSignal.timeout(15000)),
    write: (secret: string) =>
      entry.setPassword(secret, AbortSignal.timeout(15000)),
    remove: () => entry.deleteCredential(AbortSignal.timeout(15000)),
  };
}
