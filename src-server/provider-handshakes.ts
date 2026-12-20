export function codexInitialize(experimentalApi = false) {
  return {
    clientInfo: { name: 'station', title: 'Station', version: '0.1.0' },
    capabilities: { experimentalApi },
  };
}

/**
 * `requestedCapabilities` names MSP capabilities the host may grant
 * (`sessionMcp`). A host grants none unasked, and ignores a name it does not
 * know. Omitted when nothing is asked for, so that handshake is unchanged.
 */
export function museInitialize(requestedCapabilities: readonly string[] = []) {
  return {
    clientInfo: { name: 'station', title: 'Station', version: '1' },
    capabilities: {
      experimentalApi: false,
      ...(requestedCapabilities.length > 0
        ? { requestedCapabilities: [...requestedCapabilities] }
        : {}),
    },
  };
}

export function acpInitialize<Capabilities>(
  protocolVersion: number,
  clientCapabilities: Capabilities,
) {
  return {
    protocolVersion,
    clientCapabilities,
    clientInfo: { name: 'station', version: '1.0.0' },
  };
}

export function copilotClientIdentity() {
  return { clientInfo: { applicationName: 'station' } };
}

export function stationControlInitialize() {
  return {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'station', version: '1' },
  };
}

export function nativeToolsInitialize() {
  return {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'station-agent', version: '1' },
  };
}
