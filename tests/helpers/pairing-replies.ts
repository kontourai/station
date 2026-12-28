export function approvalCard(
  login: string,
  requestId = 'req-1',
  deviceName = 'Phone · Safari',
  timestamp = new Date().toISOString(),
) {
  return {
    id: `device-pairing:${requestId}`,
    kind: 'device-pairing',
    requestInstanceId: `pairing:${requestId}`,
    title: 'A device is asking to connect',
    body: `${deviceName} is waiting for approval on this Station.`,
    createdAt: timestamp,
    updatedAt: timestamp,
    deviceName,
    requestedScope: 'orchestration:read',
    unchosenScope: 'orchestration:read',
    requestKind: 'device',
    deviceOwner: 'ask',
    requesterLogin: login,
    viewerCanDecide: true,
    viewerCanApprove: true,
    numberEntry: 'here',
    viewerCanDeny: true,
    openHref: `/inbox?pairing=${requestId}`,
    source: { requestId },
  };
}

export const missingLoginAnswer = {
  status: 403,
  body: {
    error: 'login_answer_required',
    operatorCli: 'station',
    message:
      'Choose whose device this is. Reload this page, or approve it on the computer Station runs on.',
  },
};
