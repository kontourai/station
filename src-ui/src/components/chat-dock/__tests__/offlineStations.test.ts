import { expect, test } from 'vitest';
import { type StationInventory, stationSnapshot } from '../offlineStations';

const lab = { environmentId: 'lab', environmentName: 'Workshop' };
const empty = { environments: [], unavailable: [], authenticationRequired: [] };
const live = {
  authority: 'a',
  error: null,
  readAt: 123,
  data: { ...empty, environments: [{ ...lab, sessions: [] }] },
};
const down = {
  ...live,
  readAt: 456,
  data: { ...empty, unavailable: [{ ...lab, offline: true as const }] },
};
const visible = [{ environmentId: 'lab', id: 'x', title: 'Repair search' }];
const before = stationSnapshot(undefined, live, '', visible);
const held = stationSnapshot(before, down, '', []);

test('a timed out or refused connection keeps only visible text and its original time', () => {
  expect(stationSnapshot(held, down, '', [])?.stations).toEqual([
    {
      id: 'lab',
      name: 'Workshop',
      lastSeen: 123,
      offline: true,
      rows: [{ id: 'x', title: 'Repair search' }],
    },
  ]);
  expect(stationSnapshot(undefined, down, '', [])?.stations[0].rows).toEqual(
    [],
  );
  expect(
    stationSnapshot(held, down, 'other project', [])?.stations[0].rows,
  ).toEqual([]);
});

const denied: StationInventory[] = [
  { ...down, data: { ...empty, unavailable: [lab] } },
  {
    ...down,
    data: {
      ...empty,
      authenticationRequired: [{ ...lab, action: 'provision_peer_credential' }],
    },
  },
  { ...down, data: empty },
  { ...down, error: new Error('403') },
  { ...down, authority: undefined },
  { ...down, authority: 'b' },
];
test.each(denied)(
  'an unknown outage, refusal, missing Station or identity change discards earlier titles %#',
  (inventory) => {
    const revoked = stationSnapshot(held, inventory, '', []);
    expect(revoked?.stations.flatMap((station) => station.rows) ?? []).toEqual(
      [],
    );
    expect(stationSnapshot(revoked, down, '', [])?.stations[0].rows).toEqual(
      [],
    );
  },
);
