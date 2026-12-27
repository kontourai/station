import type { AuthorityObservation } from '@kontourai/station-contracts/authority-observation';
import { describe, expect, test } from 'vitest';
import type { AuthorityPersistenceContextValue } from '../../contexts/AuthorityPersistenceContext';
import {
  draftAwaitsPerson,
  personalDraftKey,
  waitingDraftKeys,
} from '../personalDraft';

const observation = (
  id: string,
  environmentId = 'env-1',
): AuthorityObservation => ({
  schemaVersion: 'station.authority-observation/v1',
  environmentId,
  principal: { kind: 'human', id },
  grant: { kind: 'operator' },
});
const confirmed = (
  who: AuthorityObservation,
): AuthorityPersistenceContextValue => ({
  status: 'verified',
  namespace: 'ns',
  observation: who,
});
const unconfirmed = (
  lastConfirmed?: AuthorityObservation,
): AuthorityPersistenceContextValue => ({
  status: 'unverified',
  namespace: null,
  observation: null,
  lastConfirmed,
});
const ALICE = observation('human:deployment:alice');
const BOB = observation('human:deployment:bob');
const key = (
  who: AuthorityPersistenceContextValue,
  partition: string | undefined = 'sign-in-1',
  ...place: (string | undefined)[]
) => personalDraftKey(who, partition, ...(place.length ? place : ['task-1']));

describe('personalDraftKey', () => {
  test('differs by person, operators included, by Station and by place', () => {
    const keys = [
      key(confirmed(ALICE)),
      key(confirmed(BOB)),
      key(confirmed(observation('human:local:operator'))),
      key(confirmed(observation('human:deployment:alice', 'env-2'))),
      key(confirmed(ALICE), 'sign-in-1', 'task-2'),
      key(confirmed(ALICE), 'sign-in-2'),
    ];
    expect(new Set(keys).size).toBe(keys.length);
  });

  test('a changed grant keeps the same draft', () => {
    const device: AuthorityObservation = {
      ...ALICE,
      grant: { kind: 'device', deviceId: 'd1', grantedScopes: ['read'] },
    };
    expect(key(confirmed(device))).toBe(key(confirmed(ALICE)));
  });

  test('there is no key without a partition or with part of the place missing', () => {
    expect(personalDraftKey(confirmed(ALICE), undefined, 'task-1')).toBe(
      undefined,
    );
    expect(key(confirmed(ALICE), 'sign-in-1', 'task-1', undefined)).toBe(
      undefined,
    );
  });

  test('unconfirmed words wait only for whoever the page last knew', () => {
    const unknown = key(unconfirmed())!;
    const alices = key(unconfirmed(ALICE))!;
    expect(draftAwaitsPerson(unknown)).toBe(true);
    expect(draftAwaitsPerson(alices)).toBe(true);
    expect(draftAwaitsPerson(key(confirmed(ALICE)))).toBe(false);
    expect(waitingDraftKeys(key(confirmed(ALICE)))).toEqual([alices, unknown]);
    expect(waitingDraftKeys(key(confirmed(BOB)))).not.toContain(alices);
    expect(waitingDraftKeys(alices)).toEqual([]);
  });
});
