/**
 * RD-2: what one of the operator's devices made stays the operator's, also
 * once the device is removed; a person's records stay theirs alone.
 */
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { ChatMemoryPolicy } from '../../../knowledge-store/chat-memory-policy.js';
import {
  isOperatorOwner,
  ownerIdsFor,
  registerOperatorOwnerSource,
  sameOwner,
} from '../operator-owner.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../principal-resolver.js';

const makeTempDir = trackTempDirs();

const OLD_PHONE = 'human:device:11111111-1111-4111-8111-111111111111';
const PERSON = 'human:tailscale-serve:someone@example.test';
const dirs: string[] = [];

afterEach(() => {
  registerOperatorOwnerSource(undefined);
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

function registerOldPhone() {
  // The pairing service's answer: the operator, and a device of theirs that
  // is current or kept as a removed one.
  registerOperatorOwnerSource({
    isOperatorOwned: (id) => id === OLD_PHONE,
    operatorOwnedIds: () => [LOCAL_OPERATOR_PRINCIPAL_ID, OLD_PHONE],
  });
}

describe('one answer to “is this the operator’s?”', () => {
  test('with nothing registered, ids compare exactly', () => {
    expect(sameOwner(LOCAL_OPERATOR_PRINCIPAL_ID, OLD_PHONE)).toBe(false);
    expect(ownerIdsFor(LOCAL_OPERATOR_PRINCIPAL_ID)).toEqual([
      LOCAL_OPERATOR_PRINCIPAL_ID,
    ]);
  });

  test('a connected Station is the same under its earlier id; a phone, another connection and one that no longer stands are not', () => {
    let standing = ['workshop', 'studio'];
    registerOperatorOwnerSource({
      isOperatorOwned: (id) => id === OLD_PHONE,
      operatorOwnedIds: () => [LOCAL_OPERATOR_PRINCIPAL_ID, OLD_PHONE],
      isStationConnection: (id) => standing.includes(id),
    });
    const now = 'station:workshop';
    const before = 'human:device:workshop';
    expect(sameOwner(now, before)).toBe(true);
    expect(sameOwner(before, now)).toBe(true);
    expect([...ownerIdsFor(now)].sort()).toEqual([before, now]);
    for (const other of [
      'station:studio',
      'human:device:studio',
      'human:device:phone',
      OLD_PHONE,
      PERSON,
      LOCAL_OPERATOR_PRINCIPAL_ID,
    ])
      expect(sameOwner(now, other), other).toBe(false);
    // An ordinary phone isn't a Station because its id has the same shape.
    expect(sameOwner('human:device:phone', 'station:phone')).toBe(false);

    standing = [];
    expect(sameOwner(now, before)).toBe(false);
    expect(ownerIdsFor(now)).toEqual([now]);
  });

  test('an old device of the operator is the operator; a person never is', () => {
    registerOldPhone();
    expect(isOperatorOwner(OLD_PHONE)).toBe(true);
    expect(sameOwner(LOCAL_OPERATOR_PRINCIPAL_ID, OLD_PHONE)).toBe(true);
    expect(sameOwner(PERSON, OLD_PHONE)).toBe(false);
    expect(sameOwner(PERSON, LOCAL_OPERATOR_PRINCIPAL_ID)).toBe(false);
    expect(sameOwner(PERSON, PERSON)).toBe(true);
    expect(ownerIdsFor(LOCAL_OPERATOR_PRINCIPAL_ID)).toEqual([
      LOCAL_OPERATOR_PRINCIPAL_ID,
      OLD_PHONE,
    ]);
    expect(ownerIdsFor(PERSON)).toEqual([PERSON]);
  });

  test('an old temporary chat stays temporary for the operator; a person reads only their own setting', () => {
    const home = makeTempDir('station-operator-owner-');
    dirs.push(home);
    mkdirSync(join(home, 'knowledge', 'chat-memory'), { recursive: true });
    const policy = new ChatMemoryPolicy(home, (id) => id);
    // Set from the old phone before the upgrade, under its own id.
    policy.set(OLD_PHONE, 'chat-1', 'temporary');
    registerOldPhone();
    expect(policy.read(LOCAL_OPERATOR_PRINCIPAL_ID, 'chat-1').mode).toBe(
      'temporary',
    );
    expect(policy.allowsRead(LOCAL_OPERATOR_PRINCIPAL_ID, 'chat-1')).toBe(
      false,
    );
    // The operator may change it, and the older setting follows.
    policy.set(LOCAL_OPERATOR_PRINCIPAL_ID, 'chat-1', 'normal');
    expect(policy.read(LOCAL_OPERATOR_PRINCIPAL_ID, 'chat-1').mode).toBe(
      'normal',
    );
    // A person's key is theirs alone.
    expect(policy.read(PERSON, 'chat-1').mode).toBe('normal');
  });
});
