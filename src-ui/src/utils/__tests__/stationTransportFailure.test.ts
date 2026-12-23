import { describe, expect, test } from 'vitest';
import { isStationTransportFailure } from '../stationTransportFailure';

describe('isStationTransportFailure', () => {
  test.each([
    'Native Station request failed: Station refused the connection.',
    'Native Station request failed: Station is unreachable on the current network.',
    'Native Station request failed: Connection to Station timed out.',
    // The connection dropped after the headers (`native_response_transport_detail`).
    'Native Station request failed: Connection to Station was reset while receiving the response.',
    'Native Station request failed: Connection to Station ended before the response finished.',
    'Native Station request failed: Station became unreachable while receiving the response.',
    'TypeError: Failed to fetch',
    'ECONNREFUSED connecting to Station',
  ])('recognizes a Station transport diagnostic: %s', (message) => {
    expect(isStationTransportFailure(new Error(message))).toBe(true);
  });

  test('does not turn an ordinary server failure into an outage claim', () => {
    expect(
      isStationTransportFailure(
        new Error('source session is already being continued'),
      ),
    ).toBe(false);
  });

  test('the generic native prefix alone never claims an outage — it also wraps refusals (#2630 delta, #2645 sol round)', () => {
    expect(
      isStationTransportFailure(
        new Error(
          'Native Station request failed: no host-authorized active Station',
        ),
      ),
    ).toBe(false);
    // But a native TRANSPORT detail behind the same prefix still matches.
    expect(
      isStationTransportFailure(
        new Error(
          'Native Station request failed: Station request timed out before response headers arrived.',
        ),
      ),
    ).toBe(true);
    // Safari's fetch failure phrase is covered.
    expect(isStationTransportFailure(new Error('Load failed'))).toBe(true);
  });

  test('an unresolved caller is a refusal, not an unresolvable host', () => {
    expect(
      isStationTransportFailure(
        new Error('Fork caller identity could not be resolved'),
      ),
    ).toBe(false);
    expect(
      isStationTransportFailure(
        new Error(
          'Native Station request failed: Station host could not be resolved.',
        ),
      ),
    ).toBe(true);
  });
});
