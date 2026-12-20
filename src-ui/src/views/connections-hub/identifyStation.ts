import {
  decodeDevicePairingPayload,
  normalizeHostInput,
} from '@kontourai/station-connect';
import { PUBLIC_STATION_HANDSHAKE_PATH } from '@kontourai/station-contracts';
import { checkHostCompatibility } from '../../lib/compatibilityLoader';
import { StationUiError } from '../../utils/StationUiError';

export interface IdentifyStationInput {
  address: string;
  payload?: string;
  manualCode?: string;
}

export async function identifyStationDestination(
  input: IdentifyStationInput,
  isTauri: boolean,
  expectedEnvironmentId?: string,
) {
  const url = new URL(normalizeHostInput(input.address));
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.pathname !== '/' && url.pathname !== '')
  ) {
    throw new StationUiError(
      'Enter the Station address without a path, password, query, or fragment.',
    );
  }
  const apiBase = url.origin;
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 10_000);
  try {
    const compatibility = await checkHostCompatibility(
      apiBase,
      controller.signal,
    );
    if (compatibility.blocking) {
      throw new StationUiError(
        !isTauri &&
          apiBase !== window.location.origin &&
          compatibility.verdict === 'unknown'
          ? 'This browser could not verify the Station. Check its address, connection and browser HTTPS settings.'
          : compatibility.reason,
      );
    }
    const transport = isTauri
      ? (await import('../../platform/native/publicHandshakeTransport'))
          .nativePublicHandshakeTransport
      : fetch;
    const response = await transport(
      `${apiBase}${PUBLIC_STATION_HANDSHAKE_PATH}`,
      { signal: controller.signal, credentials: 'omit', redirect: 'error' },
    );
    if (!response.ok)
      throw new StationUiError(
        'The Station could not be identified. Check its address and retry.',
      );
    const reader = response.body?.getReader();
    if (!reader)
      throw new StationUiError('The Station returned no identity response.');
    let text = '';
    let bytes = 0;
    const decoder = new TextDecoder();
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > 32 * 1024) {
        await reader.cancel();
        throw new StationUiError(
          'The Station returned an oversized identity response.',
        );
      }
      text += decoder.decode(chunk.value, { stream: true });
    }
    text += decoder.decode();
    const handshake: unknown = JSON.parse(text);
    if (
      !handshake ||
      typeof handshake !== 'object' ||
      !('environmentId' in handshake) ||
      typeof handshake.environmentId !== 'string' ||
      !handshake.environmentId
    ) {
      throw new StationUiError(
        'This address did not return a Station identity.',
      );
    }
    if (
      expectedEnvironmentId &&
      expectedEnvironmentId !== handshake.environmentId
    )
      throw new StationUiError(
        'A different Station answered at this saved address. Check the address with its owner.',
      );
    const offer = input.payload
      ? decodeDevicePairingPayload(input.payload)
      : null;
    if (
      input.payload &&
      (!offer || offer.environmentId !== handshake.environmentId)
    )
      throw new StationUiError(
        'The pairing code and this Station report different identities. Request a fresh code.',
      );
    return {
      apiBase,
      environmentId: handshake.environmentId,
      label: apiBase,
    };
  } finally {
    window.clearTimeout(timeout);
  }
}
