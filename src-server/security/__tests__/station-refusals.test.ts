import { expect, test, vi } from 'vitest';
import {
  STATION_REFUSAL_RECORD_EVERY_MS,
  StationRefusals,
} from '../station-refusals.js';

test('a try is written down once per address in ten minutes', () => {
  let now = 1_000;
  const write = vi.fn();
  const refusals = new StationRefusals(write, () => now);
  const attention = { deviceId: 'office', address: 'GET api/attention' };
  for (let i = 0; i < 100; i += 1) refusals.add(attention);
  refusals.add({ deviceId: 'office', address: 'PUT api/agents/:slug' });
  // Another Station's tries are its own.
  refusals.add({ ...attention, deviceId: 'studio' });
  expect(write).toHaveBeenCalledTimes(3);
  now += STATION_REFUSAL_RECORD_EVERY_MS;
  refusals.add(attention);
  expect(write).toHaveBeenCalledTimes(4);
  expect(write).toHaveBeenLastCalledWith(attention);
});

test('a Station trying everything fills neither the memory nor the record, and hides nothing', () => {
  let now = 0;
  const write = vi.fn();
  const refusals = new StationRefusals(write, () => now);
  const tryEverything = () => {
    for (let i = 0; i < 1_000; i += 1)
      refusals.add({ deviceId: 'office', address: `GET api/${i}` });
  };
  tryEverything();
  // Fifty, and one line that says there were more.
  expect(write).toHaveBeenCalledTimes(51);
  expect(write).toHaveBeenLastCalledWith({
    deviceId: 'office',
    address: 'more addresses than are written down here',
  });
  // What matters most still has its place.
  const third = {
    deviceId: 'office',
    address: 'POST api/orchestration/delegations',
    what: 'for a third Station',
  };
  refusals.add(third);
  refusals.add(third);
  expect(write).toHaveBeenCalledTimes(52);
  expect(write).toHaveBeenLastCalledWith({
    deviceId: 'office',
    address: 'POST api/orchestration/delegations (for a third Station)',
  });
  now += STATION_REFUSAL_RECORD_EVERY_MS;
  tryEverything();
  expect(write).toHaveBeenCalledTimes(52 + 51);
});
