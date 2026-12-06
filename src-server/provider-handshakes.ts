export function codexInitialize(experimentalApi = false) {
  return {
    clientInfo: { name: 'station', title: 'Station', version: '0.1.0' },
    capabilities: { experimentalApi },
  };
}

export function museInitialize() {
  return {
    clientInfo: { name: 'station', title: 'Station', version: '1' },
    capabilities: { experimentalApi: false },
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
