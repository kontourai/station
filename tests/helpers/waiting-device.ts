/** Checked against the running Station in owner-after-update-startup.test.ts. */
export const waitingDeviceReply = {
  status: 403,
  body: {
    success: false,
    code: 'station_owner_only',
    error:
      'This device isn’t confirmed yet. If it’s the Station owner’s, confirm it on the computer Station runs on, in Manage Station › Devices with access.',
    details: { deviceWaiting: true },
  },
} as const;

// A direct link conceals the Project even while the list explains the wait.
export const hiddenProjectReply = {
  status: 404,
  body: { success: false, error: 'Project not found' },
} as const;

export const phoneObservation = (
  principalId = 'human:device:phone',
  { deviceId = 'phone', environmentId = 'environment', limited = true } = {},
) =>
  ({
    schemaVersion: 'station.authority-observation/v1',
    environmentId,
    principal: { kind: 'human', id: principalId },
    grant: {
      kind: 'device',
      deviceId,
      grantedScopes: limited
        ? ['orchestration:read']
        : [
            'orchestration:read',
            'orchestration:operate',
            'terminal:operate',
            'access:manage',
          ],
    },
  }) as const;
