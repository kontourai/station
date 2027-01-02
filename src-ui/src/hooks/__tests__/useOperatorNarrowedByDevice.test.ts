import {
  AUTHORITY_OBSERVATION_SCHEMA_VERSION,
  type AuthorityObservation,
} from '@kontourai/station-contracts/authority-observation';
import { describe, expect, test } from 'vitest';
import { operatorNarrowedByDevice } from '../useOperatorNarrowedByDevice';
import { settingsStationAccess } from '../useStationPolicyReadOnly';

const observation = (
  principal: string,
  grant:
    | { kind: 'operator' }
    | { kind: 'device'; deviceId: string; grantedScopes: string[] },
): AuthorityObservation => ({
  schemaVersion: AUTHORITY_OBSERVATION_SCHEMA_VERSION,
  environmentId: 'station',
  principal: { kind: 'human' as const, id: principal },
  grant,
});
const OPERATOR = 'human:local:operator';
const device = (grantedScopes: string[]) => ({
  kind: 'device' as const,
  deviceId: 'd',
  grantedScopes,
});

describe('RD-1: the operator through a narrowed device, as the app reads it', () => {
  test('a device of the operator without the host shell is narrowed', () => {
    expect(
      operatorNarrowedByDevice(
        observation(
          OPERATOR,
          device(['orchestration:read', 'orchestration:operate']),
        ),
      ),
    ).toBe(true);
    expect(
      operatorNarrowedByDevice(
        observation(OPERATOR, device(['orchestration:read'])),
      ),
    ).toBe(true);
  });
  test('the operator credential, an owner device and another person are not', () => {
    expect(
      operatorNarrowedByDevice(observation(OPERATOR, { kind: 'operator' })),
    ).toBe(false);
    expect(
      operatorNarrowedByDevice(
        observation(
          OPERATOR,
          device([
            'orchestration:read',
            'orchestration:operate',
            'terminal:operate',
          ]),
        ),
      ),
    ).toBe(false);
    // Another person is a Member, read-only by that rule instead.
    const person = observation(
      'human:tailscale-serve:sam@example.test',
      device(['orchestration:read']),
    );
    expect(operatorNarrowedByDevice(person)).toBe(false);
    expect(settingsStationAccess(person)).toBe('Member');
    expect(operatorNarrowedByDevice(null)).toBe(false);
  });
});
