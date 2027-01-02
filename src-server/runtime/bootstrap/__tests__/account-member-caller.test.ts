/**
 * #3586: the member-caller decisions that HTTP cannot reach on demand. The
 * production composition is exercised by
 * `runtime-routes-project-guest-admin.test.ts` (sessions),
 * `runtime-routes-account-personal-tokens.test.ts` (tokens) and the agent
 * audience and station-control scope suites; this pins the branches they
 * cannot reach: a token that stops resolving between the gate and a Project
 * read is no caller, `agentOwnerMemberCaller` (the Task board and knowledge
 * roots' synchronous rule) and `agentAudienceForMemberCaller` (the Agent
 * audience gate's decision, including tokens, which the gate refuses on
 * every Agent path before audience is consulted).
 *
 * Authority model v2 (RD-1, RD-7, RD-10): only the operator keeps operator
 * rules. Every other person, however they arrived, is a member; a remote
 * Station is no caller. The cases that used to assert "an untied request
 * keeps operator rules" are inverted below.
 */
import { describe, expect, test, vi } from 'vitest';
import {
  accountMemberCaller,
  agentAudienceForMemberCaller,
  agentOwnerMemberCaller,
} from '../account-member-caller.js';

const ACCOUNT = 'human:deployment:0123abcd';
const TAILNET_PERSON = 'human:tailscale-serve:guest@example.test';
const OPERATOR = 'human:local:operator';
const request = new Request('https://station.example.test/api/projects');
const principal = (id: string) => ({
  id,
  kind: id.startsWith('station:') ? ('station' as const) : ('human' as const),
  display: id,
});
const transport = (
  facts: 'operator' | 'service' | 'hosted-tenant' | 'remote-station' | 'other',
  resolved?: string,
) => ({
  requestFacts: () => facts,
  requestPrincipal: () => (resolved ? principal(resolved) : undefined),
});

describe('accountMemberCaller', () => {
  test('a token that no longer resolves is no caller, not the operator', async () => {
    expect(
      await accountMemberCaller(request, {
        accountToken: () => null,
        agentOwnerId: () => undefined,
        ...transport('operator'),
      }),
    ).toEqual({ kind: 'none' });
  });

  test('a current account token is a member', async () => {
    expect(
      await accountMemberCaller(request, {
        accountToken: () => ACCOUNT,
        agentOwnerId: () => undefined,
        ...transport('other', ACCOUNT),
      }),
    ).toEqual({ kind: 'member', via: 'personal-token', principalId: ACCOUNT });
  });

  test('v2: only the operator keeps operator rules; a Tailscale person is a member (inverted)', async () => {
    const untied = (facts: Parameters<typeof transport>[0], id?: string) =>
      accountMemberCaller(request, {
        accountToken: () => undefined,
        agentOwnerId: () => undefined,
        ...transport(facts, id),
      });
    await expect(untied('operator')).resolves.toBeUndefined();
    await expect(untied('other', OPERATOR)).resolves.toBeUndefined();
    await expect(untied('other', TAILNET_PERSON)).resolves.toEqual({
      kind: 'member',
      via: 'person',
      principalId: TAILNET_PERSON,
    });
    // Station's own server code and a hosted tenant keep their own rules,
    // stated explicitly rather than by falling through.
    await expect(untied('service')).resolves.toBeUndefined();
    await expect(untied('hosted-tenant')).resolves.toBeUndefined();
  });

  // A remote Station is a Station (each place decides: main's answer for
  // Project and chat reads, refused elsewhere), never operator rules.
  test('v2: a remote Station is a Station and an unresolved principal no caller, never operator rules', async () => {
    const untied = (facts: Parameters<typeof transport>[0], id?: string) =>
      accountMemberCaller(request, {
        accountToken: () => undefined,
        agentOwnerId: () => undefined,
        ...transport(facts, id),
      });
    await expect(untied('remote-station')).resolves.toEqual({
      kind: 'station',
    });
    await expect(untied('other', 'station:peer-1')).resolves.toEqual({
      kind: 'none',
    });
    await expect(untied('other')).resolves.toEqual({ kind: 'none' });
  });

  test('an invalid account credential is no caller even with a token', async () => {
    expect(
      await accountMemberCaller(request, {
        authenticate: async () => ({ kind: 'invalid', reason: 'expired' }),
        accountToken: () => ACCOUNT,
        agentOwnerId: () => undefined,
        ...transport('operator'),
      }),
    ).toEqual({ kind: 'none' });
  });
});

describe('agentOwnerMemberCaller', () => {
  test('an account owner is a member, an owner-less call is no caller, the operator keeps operator rules', () => {
    expect(agentOwnerMemberCaller(ACCOUNT)).toEqual({
      kind: 'member',
      via: 'agent-owner',
      principalId: ACCOUNT,
    });
    expect(agentOwnerMemberCaller(null)).toEqual({ kind: 'none' });
    expect(agentOwnerMemberCaller(OPERATOR)).toBeUndefined();
    expect(agentOwnerMemberCaller(undefined)).toBeUndefined();
  });

  test('v2: a person-owned session is held to membership; a remote Station owner is no caller (inverted)', () => {
    expect(agentOwnerMemberCaller(TAILNET_PERSON)).toEqual({
      kind: 'member',
      via: 'agent-owner',
      principalId: TAILNET_PERSON,
    });
    expect(agentOwnerMemberCaller('station:peer-1')).toEqual({ kind: 'none' });
    expect(agentOwnerMemberCaller('service:scheduler')).toBeUndefined();
  });

  test('history under the retired device principal of an operator-bound device is the operator', () => {
    const legacy = 'human:device:0f1e2d3c';
    expect(agentOwnerMemberCaller(legacy)).toEqual({
      kind: 'member',
      via: 'agent-owner',
      principalId: legacy,
    });
    expect(
      agentOwnerMemberCaller(legacy, (id) => id === legacy),
    ).toBeUndefined();
  });
});

describe('agentAudienceForMemberCaller', () => {
  const deps = (current = 'human:deployment:current') => ({
    currentPrincipalId: vi.fn(async () => current),
    admissions: (principalId: string) => principalId,
  });

  test('an account session is re-resolved through the current principal', async () => {
    const d = deps();
    await expect(
      agentAudienceForMemberCaller(
        { kind: 'member', via: 'account-session', principalId: ACCOUNT },
        d,
      ),
    ).resolves.toEqual({
      kind: 'member',
      admissions: 'human:deployment:current',
    });
    expect(d.currentPrincipalId).toHaveBeenCalledTimes(1);
  });

  test('an account-tied token is re-resolved through the current principal too', async () => {
    const d = deps();
    await expect(
      agentAudienceForMemberCaller(
        { kind: 'member', via: 'personal-token', principalId: ACCOUNT },
        d,
      ),
    ).resolves.toEqual({
      kind: 'member',
      admissions: 'human:deployment:current',
    });
    expect(d.currentPrincipalId).toHaveBeenCalledTimes(1);
  });

  test('a station-control owner uses its recorded owner', async () => {
    const d = deps();
    await expect(
      agentAudienceForMemberCaller(
        { kind: 'member', via: 'agent-owner', principalId: ACCOUNT },
        d,
      ),
    ).resolves.toEqual({ kind: 'member', admissions: ACCOUNT });
    expect(d.currentPrincipalId).not.toHaveBeenCalled();
  });

  test('no caller is admitted to no Agent; an untied request keeps operator rules', async () => {
    await expect(
      agentAudienceForMemberCaller({ kind: 'none' }, deps()),
    ).resolves.toEqual({ kind: 'none' });
    await expect(
      agentAudienceForMemberCaller(undefined, deps()),
    ).resolves.toEqual({ kind: 'operator' });
  });
});
