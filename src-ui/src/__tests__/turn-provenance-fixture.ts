export const gap = {
  state: 'unavailable',
  reason: 'not-reported-by-engine',
} as const;
const stationGap = {
  state: 'unavailable',
  reason: 'not-captured-by-station',
} as const;

export function observed<T>(value: T, eventId = 'e1') {
  return {
    state: 'observed' as const,
    value,
    observedFrom: [{ eventId, method: 'turn.completed' as const }],
  };
}

export function envelope(overrides: Record<string, unknown> = {}) {
  return {
    envelopeVersion: 1,
    sessionId: 'thread-1',
    turnId: 'turn-7',
    outcome: 'completed',
    observedAt: '2026-08-01T00:00:00.000Z',
    engine: observed({ provider: 'claude' }),
    requestedModel: gap,
    reportedModel: gap,
    tools: gap,
    usage: gap,
    routingReceipt: stationGap,
    sources: stationGap,
    trustReport: stationGap,
    ...overrides,
  };
}
