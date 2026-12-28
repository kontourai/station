import { describe, expect, test } from 'vitest';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../identity/principal-resolver.js';
import { chatOwnerMayReadProjectMemory } from '../project-memory-audience.js';

describe('may whoever a chat belongs to read its Project’s memory', () => {
  test.each([
    ['the Station owner', LOCAL_OPERATOR_PRINCIPAL_ID, true],
    ['a person', 'human:tailscale-serve:member@example.test', false],
    ['another Station', 'station:peer-station', false],
    ['an owner that is not known', undefined, false],
    ['a hosted tenant’s person', 'human:tenant:alpha:alice', false],
  ] as const)('%s: %s', (_label, chatOwnerId, may) => {
    expect(
      chatOwnerMayReadProjectMemory({
        chatOwnerId,
        projectSlug: 'export',
        readByOthers: false,
      }),
    ).toBe(may);
    // Everybody in a channel reads the answer, so not even the owner's run.
    expect(
      chatOwnerMayReadProjectMemory({
        chatOwnerId,
        projectSlug: 'export',
        readByOthers: true,
      }),
    ).toBe(false);
  });

  test('no Project, no memory', () => {
    expect(
      chatOwnerMayReadProjectMemory({
        chatOwnerId: LOCAL_OPERATOR_PRINCIPAL_ID,
        projectSlug: '',
        readByOthers: false,
      }),
    ).toBe(false);
  });
});
