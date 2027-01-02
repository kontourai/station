import {
  HOST_DEVICE_PROOF_HEADER,
  HOST_DEVICE_PROOF_NONCE_PATH,
  signHostDeviceProof,
} from '@kontourai/station-shared/host-device-proof';
import {
  type HostEnrollmentResult,
  type PinnedHost,
  pinnedHostRequest,
} from '@kontourai/station-shared/pinned-host-client';

export async function nonce(host: PinnedHost, credential: string) {
  const response = await pinnedHostRequest(host, {
    method: 'POST',
    path: HOST_DEVICE_PROOF_NONCE_PATH,
    headers: { authorization: `Bearer ${credential}` },
  });
  return {
    status: response.status,
    body: JSON.parse(response.body.toString() || 'null'),
  };
}

/** A pinned request from the enrolled app, signed unless told otherwise. */
export async function appRequest(
  host: PinnedHost,
  enrolled: HostEnrollmentResult,
  request: { method: string; path: string; body?: string },
  sign: {
    with?: HostEnrollmentResult['deviceKey'];
    nonce?: string;
    signedPath?: string;
    signedBody?: string;
    proof?: false;
  } = {},
) {
  const headers: Record<string, string> = {
    authorization: `Bearer ${enrolled.credential}`,
  };
  if (request.body !== undefined) headers['content-type'] = 'application/json';
  if (sign.proof !== false) {
    const issued =
      sign.nonce ?? (await nonce(host, enrolled.credential)).body.nonce;
    headers[HOST_DEVICE_PROOF_HEADER] = signHostDeviceProof(
      {
        pin: enrolled.pin,
        deviceId: enrolled.device.id,
        method: request.method,
        target: sign.signedPath ?? request.path,
        nonce: issued,
        body: Buffer.from(sign.signedBody ?? request.body ?? ''),
      },
      sign.with ?? enrolled.deviceKey,
    );
  }
  const response = await pinnedHostRequest(host, {
    method: request.method,
    path: request.path,
    headers,
    ...(request.body !== undefined ? { body: request.body } : {}),
  });
  const text = response.body.toString();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}
