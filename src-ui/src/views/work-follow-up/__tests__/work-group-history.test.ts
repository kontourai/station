// @vitest-environment jsdom

import { beforeEach, expect, test } from 'vitest';
import { lastWorkGroup, rememberWorkGroup } from '../work-group-history';

beforeEach(() => localStorage.clear());

test('grouping follows the verified Station and Project, including the all-projects view', () => {
  rememberWorkGroup('a', 'app', 'tracker');
  rememberWorkGroup('a', undefined, 'status');
  rememberWorkGroup('b', 'app', 'agent');
  expect(lastWorkGroup('a', 'app')).toBe('tracker');
  expect(lastWorkGroup('a')).toBe('status');
  expect(lastWorkGroup('a', 'other')).toBeUndefined();
  expect(lastWorkGroup('b', 'app')).toBe('agent');
  const saved = Object.entries(localStorage);
  rememberWorkGroup(null, 'app', 'chat');
  expect(lastWorkGroup(null, 'app')).toBeUndefined();
  expect(Object.entries(localStorage)).toEqual(saved);
});

test('one history retains the 32 most recently changed groupings', () => {
  for (let i = 0; i < 32; i++) rememberWorkGroup('a', String(i), 'task');
  rememberWorkGroup('a', '0', 'stack');
  rememberWorkGroup('a', '32', 'tracker');
  expect(localStorage.length).toBe(1);
  expect(lastWorkGroup('a', '1')).toBeUndefined();
  expect(lastWorkGroup('a', '0')).toBe('stack');
  expect(lastWorkGroup('a', '32')).toBe('tracker');
});

test('a corrupt grouping history falls back and the next choice repairs it', () => {
  localStorage.setItem('station.workMap.lastGroupByContext', '{');
  expect(lastWorkGroup('a', 'app')).toBeUndefined();
  rememberWorkGroup('a', 'app', 'knowledge');
  expect(lastWorkGroup('a', 'app')).toBe('knowledge');
});
