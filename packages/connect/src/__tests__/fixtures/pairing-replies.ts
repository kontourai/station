/** Values minted per request. Server assertions supply the actual IDs and match the clock fields. */
type RequestIdentity = {
  requestId: string;
  offerId: string;
  createdAt: number;
  expiresAt: number;
};

export function pairingReplies(
  login: string,
  deviceName: string,
  deviceOwner: 'ask' | 'operator' | 'person' | 'operator-required',
  surface: 'operator' | 'app' | 'passkey' = 'operator',
  identity: RequestIdentity = {
    requestId: 'owner-request',
    offerId: 'owner-offer',
    createdAt: Date.now(),
    expiresAt: Date.now() + 60_000,
  },
  /** Set only where the Station gives the owner's own device its standing. */
  { ownDeviceActsAsOwner }: { ownDeviceActsAsOwner?: true } = {},
) {
  const request = {
    requestId: identity.requestId,
    offerId: identity.offerId,
    createdAt: identity.createdAt,
    expiresAt: identity.expiresAt,
    deviceName,
    scope:
      surface === 'operator'
        ? 'orchestration:read orchestration:operate terminal:operate access:manage'
        : 'orchestration:read',
    kind: 'device',
    source: 'tailnet',
    requester: { provider: 'tailscale-serve', login },
  };
  return {
    list: {
      status: 200,
      body: {
        requests: [
          {
            ...request,
            status: 'pending',
            deviceOwner,
            ...(ownDeviceActsAsOwner ? { ownDeviceActsAsOwner } : {}),
            ...(surface === 'app' ? { numberEntry: 'here' } : {}),
          },
        ],
      },
    },
    confirmed: (
      bind: boolean,
      approvalId = 'approval',
      approvedAt = Date.now(),
    ) => ({
      status: 200,
      body: {
        ...request,
        status: 'confirmed',
        ...(bind
          ? {
              principalBinding: {
                provider: 'tailscale-serve',
                subject: login,
                approvedAt,
                approvalId,
                approvedBy: 'human:local:operator',
              },
              personBindingApproved: true,
            }
          : {}),
      },
    }),
  };
}
