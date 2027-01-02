/** @vitest-environment jsdom */
import { onlineManager } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
  followStationOnline,
  holdStationReads,
  mayReachStation,
  publishStationAnswers,
} from '../lib/stationOnline';

const network = (up: boolean) => {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(up);
  window.dispatchEvent(new Event(up ? 'online' : 'offline'));
};

let stop: () => void;
beforeEach(() => {
  followStationOnline();
  stop = onlineManager.subscribe(() => {});
  network(true);
  publishStationAnswers(true);
});
afterEach(() => {
  stop();
  vi.restoreAllMocks();
});

test('without internet a Station that answers is not offline', () => {
  network(false);
  expect(onlineManager.isOnline()).toBe(true);
});

test('offline is a lost network and a Station that no longer answers', () => {
  network(false);
  publishStationAnswers(false);
  expect(onlineManager.isOnline()).toBe(false);
  // Either one coming back is enough.
  publishStationAnswers(true);
  expect(onlineManager.isOnline()).toBe(true);
  publishStationAnswers(false);
  network(true);
  expect(onlineManager.isOnline()).toBe(true);
});

test('a Station that is down while the network is there keeps being asked', () => {
  publishStationAnswers(false);
  expect(onlineManager.isOnline()).toBe(true);
});

test('held reads wait for every hold, and then follow the connection', () => {
  const first = holdStationReads();
  const second = holdStationReads();
  expect(onlineManager.isOnline()).toBe(false);
  first();
  network(true);
  expect(onlineManager.isOnline()).toBe(false);
  second();
  expect(onlineManager.isOnline()).toBe(true);
});

test('a write is tried while either the network or the Station is there', () => {
  network(false);
  expect(mayReachStation()).toBe(true);
  publishStationAnswers(false);
  expect(mayReachStation()).toBe(false);
  network(true);
  expect(mayReachStation()).toBe(true);
  // Reads held for a moment say nothing about the connection.
  const release = holdStationReads();
  expect(mayReachStation()).toBe(true);
  release();
});
