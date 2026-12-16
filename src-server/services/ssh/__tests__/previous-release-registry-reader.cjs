'use strict';
// The paired-device registry reader of the release before settled names, frozen
// from its source (`validateRegistry` and its key sets in
// `device-pairing-service.ts` at the commit the settled-name change started
// from). An installer rollback restarts that release against the data home the
// newer build wrote, so the newer build's registry must still pass these
// checks: this runs them in their own process, as that release would, against
// the file a current service wrote.
//
//   node previous-release-registry-reader.cjs <registry-path> <environment-id>
//
// Exit 0 and `ok` when the release would read it; exit 1 and its own message
// ("Invalid paired-device registry schema or environment" or "Invalid
// paired-device record") when it would refuse to start.
const { readFileSync } = require('node:fs');

const REGISTRY_SCHEMA_VERSION = 3;
const REGISTRY_KEYS = new Set(['schemaVersion', 'environmentId', 'devices']);
const DEVICE_RECORD_KEYS = new Set([
  'id',
  'name',
  'scope',
  'kind',
  'createdAt',
  'issuedAt',
  'lastUsedAt',
  'revokedAt',
  'credentialHash',
  'clientInstanceId',
  'pushSubscription',
  'source',
  'requester',
  'activityTracking',
  'lastSeenFrom',
  'usageCount',
  'lastActiveDay',
  'revocation',
  'locality',
  'mintKind',
  'homeControlGrantRevision',
  'principalBinding',
  'credentialAliases',
  'relayEnrollmentId',
  'pendingEnrollmentId',
  'nativePush',
]);

function hasOnlyKnownKeys(value, knownKeys) {
  return Object.keys(value).every((key) => knownKeys.has(key));
}

function validateRegistry(value, environmentId) {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Invalid paired-device registry');
  if (
    !hasOnlyKnownKeys(value, REGISTRY_KEYS) ||
    value.schemaVersion !== REGISTRY_SCHEMA_VERSION ||
    value.environmentId !== environmentId ||
    !Array.isArray(value.devices)
  )
    throw new Error('Invalid paired-device registry schema or environment');
  for (const device of value.devices) {
    if (
      !device ||
      !hasOnlyKnownKeys(device, DEVICE_RECORD_KEYS) ||
      typeof device.id !== 'string' ||
      typeof device.name !== 'string' ||
      typeof device.scope !== 'string' ||
      typeof device.createdAt !== 'number' ||
      typeof device.credentialHash !== 'string'
    )
      throw new Error('Invalid paired-device record');
  }
  return value.devices.map((device) => ({ id: device.id, name: device.name }));
}

try {
  const [registryPath, environmentId] = process.argv.slice(2);
  const devices = validateRegistry(
    JSON.parse(readFileSync(registryPath, 'utf8')),
    environmentId,
  );
  process.stdout.write(`${JSON.stringify({ ok: true, devices })}\n`);
} catch (error) {
  process.stdout.write(
    `${JSON.stringify({ ok: false, error: error.message })}\n`,
  );
  process.exit(1);
}
