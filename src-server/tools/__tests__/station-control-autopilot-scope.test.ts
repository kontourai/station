import { describe, expect, it } from 'vitest';
import {
  type StationControlDispatchTarget,
  type StationControlPolicyCaller,
  stationControlScopeRefusal,
} from '../station-control-policy.js';

const caller: StationControlPolicyCaller = {
  assurance: 'delegated-custody',
  sessionId: 'parent-session-1',
  principal: {
    id: 'human:local:operator',
    elevationEligible: true,
    isOperator: true,
  },
  projectIdSource: 'session-record',
  localProjectId: 'proj-station',
};

describe('stationControlScopeRefusal with shared Autopilot parent-child lineage', () => {
  it('allows a non-bound parent session to steer its own spawned host child when both share an active Autopilot grant', () => {
    const target: StationControlDispatchTarget = {
      ownerId: 'human:local:operator',
      scope: { kind: 'project', id: 'proj-station' },
      host: true,
      autopilotParentSessionIds: ['parent-session-1'],
      remote: false,
      ownerHoldsAction: true,
    };

    expect(stationControlScopeRefusal(caller, target)).toBeUndefined();
  });

  it('still refuses an unrelated non-bound session attempting to steer a host session', () => {
    const target: StationControlDispatchTarget = {
      ownerId: 'human:local:operator',
      scope: { kind: 'project', id: 'proj-station' },
      host: true,
      autopilotParentSessionIds: ['some-other-parent'],
      remote: false,
      ownerHoldsAction: true,
    };

    expect(stationControlScopeRefusal(caller, target)).toMatchObject({
      code: 'station_control_out_of_scope',
    });
  });

  it('still refuses cross-project steering even with shared Autopilot parent lineage', () => {
    const target: StationControlDispatchTarget = {
      ownerId: 'human:local:operator',
      scope: { kind: 'project', id: 'proj-other' },
      host: true,
      autopilotParentSessionIds: ['parent-session-1'],
      remote: false,
      ownerHoldsAction: true,
    };

    expect(stationControlScopeRefusal(caller, target)).toMatchObject({
      code: 'station_control_out_of_scope',
    });
  });
});
