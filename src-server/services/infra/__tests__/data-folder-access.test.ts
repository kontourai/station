import type { StationHomeClosing } from '@kontourai/station-shared/station-home-folder';
import { expect, test, vi } from 'vitest';
import { closedAtStart, DataFolderAccess } from '../data-folder-access.js';

const { changes } = vi.hoisted(() => ({ changes: { soFar: 0 } }));
vi.mock('@kontourai/station-shared/station-home-folder', async (original) => ({
  ...(await original<
    typeof import('@kontourai/station-shared/station-home-folder')
  >()),
  othersChangedSoFar: () => changes.soFar,
}));

test('private at the start, and tells at once what Station itself changed since', () => {
  let answer: StationHomeClosing = { state: 'private' };
  const look = vi.fn(() => answer);
  const access = new DataFolderAccess('/home', look, () => 0);
  // Opened by another program: still nothing.
  answer = { state: 'open', reason: 'refused', path: '/home' };
  expect(access.disclosure()).toBeUndefined();
  changes.soFar += 1;
  expect(access.disclosure()).toBeUndefined();
  const found = {
    reason: 'others',
    path: '/home/config/a/b',
    others: { changed: '/home/config/a/b' },
  } as const;
  answer = { state: 'open', ...found };
  changes.soFar += 1;
  expect(access.disclosure()).toEqual(found);
  expect(access.disclosure()).toEqual(found);
  expect(look).toHaveBeenCalledTimes(3);
});

test.each([
  { state: 'unknown' },
  { state: 'open', reason: 'unsure', path: '/home' },
] as const)('a look without an answer is asked again: %o', (nothing) => {
  let answer: StationHomeClosing = { state: 'private' };
  let time = 0;
  const look = vi.fn(() => answer);
  const access = new DataFolderAccess('/home', look, () => time);
  changes.soFar += 1;
  answer = nothing;
  expect(access.disclosure()).toBeUndefined();
  const others = { changed: '/home/config/a' };
  answer = { state: 'open', reason: 'others', path: '/home/config/a', others };
  time = 59_000;
  expect(access.disclosure()).toBeUndefined();
  expect(look).toHaveBeenCalledTimes(2);
  time = 60_000;
  expect(access.disclosure()).toMatchObject({ others });
});

test('tells nothing about a private folder, or one it cannot judge', () => {
  for (const state of ['private', 'unknown'] as const) {
    const look = vi.fn(() => ({ state }));
    const access = new DataFolderAccess('/home', look);
    expect(access.disclosure()).toBeUndefined();
    expect(access.disclosure()).toBeUndefined();
    expect(look).toHaveBeenCalledOnce();
  }
});

test('tells what is open, looks again after a minute, and is quiet once it is private', () => {
  let time = 0;
  let answer: StationHomeClosing = {
    state: 'open',
    reason: 'owner',
    path: '/home/config',
  };
  const look = vi.fn(() => answer);
  const access = new DataFolderAccess('/home', look, () => time);
  const told = { reason: 'owner', path: '/home/config' };
  expect(access.disclosure()).toEqual(told);
  time = 59_000;
  expect(access.disclosure()).toEqual(told);
  expect(look).toHaveBeenCalledOnce();
  time = 60_000;
  // A look without an answer doesn't take it back.
  answer = { state: 'unknown' };
  expect(access.disclosure()).toEqual(told);
  time = 120_000;
  answer = { state: 'private' };
  expect(access.disclosure()).toBeUndefined();
  expect(look).toHaveBeenCalledTimes(3);
});

test('keeps what the start found when a later look sees nothing', () => {
  closedAtStart({ state: 'open', reason: 'refused', path: '/home' });
  let answer: StationHomeClosing = { state: 'unknown' };
  let time = 0;
  const access = new DataFolderAccess(
    '/home',
    () => answer,
    () => time,
  );
  expect(access.disclosure()).toEqual({ reason: 'refused', path: '/home' });
  time = 60_000;
  expect(access.disclosure()).toEqual({ reason: 'refused', path: '/home' });
  time = 120_000;
  answer = { state: 'private' };
  expect(access.disclosure()).toBeUndefined();
});

test('passes on whose it is and how many', () => {
  const found = {
    reason: 'owner',
    path: '/home/data/x',
    others: { name: 'PC\\Sam', files: 2 },
  } as const;
  const access = new DataFolderAccess('/home', () => ({
    state: 'open',
    ...found,
  }));
  expect(access.disclosure()).toEqual(found);
});

test('a look that could not verify takes nothing back that was sure', () => {
  let answer: StationHomeClosing = {
    state: 'open',
    reason: 'refused',
    path: '/home',
  };
  let time = 0;
  const access = new DataFolderAccess(
    '/home',
    () => answer,
    () => time,
  );
  answer = { state: 'open', reason: 'unsure', path: '/home' };
  time = 60_000;
  expect(access.disclosure()).toEqual({ reason: 'refused', path: '/home' });
  // The same for what the start was sure of.
  closedAtStart({ state: 'open', reason: 'refused', path: '/home/config' });
  expect(new DataFolderAccess('/home', () => answer).disclosure()).toEqual({
    reason: 'refused',
    path: '/home/config',
  });
});
