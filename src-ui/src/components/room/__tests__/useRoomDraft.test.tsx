/** @vitest-environment jsdom */
import type { AuthorityObservation } from '@kontourai/station-contracts/authority-observation';
import { act, renderHook } from '@testing-library/react';
import { beforeEach, expect, test } from 'vitest';
import {
  personalDraftKey,
  resetWaitingDraftsForTests,
} from '../../../lib/personalDraft';
import { useRoomDraft } from '../useRoomDraft';

const person = (id: string): AuthorityObservation => ({
  schemaVersion: 'station.authority-observation/v1',
  environmentId: 'env-1',
  principal: { kind: 'human', id },
  grant: { kind: 'operator' },
});
const ALICE = person('human:deployment:alice');
const BOB = person('human:deployment:bob');
const keyOf = (who?: AuthorityObservation, lastConfirmed = who) =>
  personalDraftKey(
    who
      ? { status: 'verified', namespace: 'ns', observation: who }
      : {
          status: 'unverified',
          namespace: null,
          observation: null,
          lastConfirmed,
        },
    'sign-in',
    'room',
  );
const open = (key: string | undefined) => renderHook(() => useRoomDraft(key));

beforeEach(() => {
  sessionStorage.clear();
  resetWaitingDraftsForTests();
});

test('text too long to join waits under its writer, through a reload, and opens next', () => {
  const earlier = 'a'.repeat(40_000);
  const later = 'b'.repeat(40_000);
  const saving = open(keyOf(ALICE));
  act(() => saving.result.current[1](earlier));
  saving.unmount();
  const outage = open(keyOf());
  act(() => outage.result.current[1](later));
  outage.unmount();

  const confirmed = open(keyOf(ALICE));
  expect(confirmed.result.current[0]).toBe(earlier);
  confirmed.unmount();
  expect(open(keyOf(BOB)).result.current[0]).toBe('');

  resetWaitingDraftsForTests();
  const reloaded = open(keyOf(ALICE));
  expect(reloaded.result.current[0]).toBe(earlier);
  // Sent: the box empties and the other text takes its place, once.
  act(() => reloaded.result.current[1](''));
  expect(reloaded.result.current[0]).toBe(later);
  act(() => reloaded.result.current[1](''));
  expect(reloaded.result.current[0]).toBe('');
});
