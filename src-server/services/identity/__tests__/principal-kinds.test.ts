import { describe, expect, test } from 'vitest';
import {
  heldToProjectRoles,
  mayUseStoredConversation,
} from '../principal-kinds.js';

describe('heldToProjectRoles (authority model v2)', () => {
  test('every person is held to Project roles on a personal Station; the operator, services and tenants are not', () => {
    for (const id of [
      'human:tailscale-serve:bob@example.test',
      'human:deployment:issuer:carol',
      'human:device:unconfirmed-tablet',
      'station:peer',
    ])
      expect(heldToProjectRoles(id), id).toBe(true);
    for (const id of ['human:local:operator', 'service:indexer', 'tenant:a'])
      expect(heldToProjectRoles(id), id).toBe(false);
    // History under a device bound to the operator stays the operator's.
    expect(
      heldToProjectRoles(
        'human:device:own-phone',
        (id) => id === 'human:device:own-phone',
      ),
    ).toBe(false);
  });

  test('a bare host account name an older composition recorded is the operator; an empty or malformed id is held', () => {
    expect(heldToProjectRoles('brian')).toBe(false);
    expect(heldToProjectRoles('')).toBe(true);
    expect(heldToProjectRoles('unknown:kind')).toBe(true);
  });

  test('a hosted Station keeps its tenant rule: only deployment accounts are held to memberships', () => {
    expect(
      heldToProjectRoles('human:deployment:issuer:carol', undefined, true),
    ).toBe(true);
    for (const id of [
      'human:tailscale-serve:bob@example.test',
      'tenant:a',
      'tenant-alias',
    ])
      expect(heldToProjectRoles(id, undefined, true), id).toBe(false);
  });
});

describe('mayUseStoredConversation (E-29)', () => {
  test('its owner, or the operator outside an agent; a remote Station never', () => {
    const owner = 'human:tailscale-serve:bob@example.test';
    expect(mayUseStoredConversation(owner, owner, false)).toBe(true);
    expect(mayUseStoredConversation(owner, owner, true)).toBe(true);
    expect(mayUseStoredConversation(owner, 'human:local:operator', false)).toBe(
      true,
    );
    expect(mayUseStoredConversation(owner, 'human:local:operator', true)).toBe(
      false,
    );
    expect(
      mayUseStoredConversation(
        owner,
        'human:tailscale-serve:eve@example.test',
        false,
      ),
    ).toBe(false);
    expect(
      mayUseStoredConversation('station:peer', 'station:peer', false),
    ).toBe(false);
  });
});
