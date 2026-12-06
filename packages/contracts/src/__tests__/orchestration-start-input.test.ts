import { describe, expect, expectTypeOf, it } from 'vitest';
import type { OrchestrationStartSessionInput } from '../orchestration.js';
import type { ProviderSessionStartInput } from '../provider.js';

/**
 * The public start command is the provider's start input without the fields
 * only the server may set: the credential a start runs on is chosen by Station,
 * and a caller's statement of which account it expected is a precondition the
 * foreground composition carries, never a field of a command body.
 */
describe('OrchestrationStartSessionInput omits the server-owned fields', () => {
  it('has neither the credential selector nor the credential expectation', () => {
    type PublicKeys = keyof OrchestrationStartSessionInput;
    expectTypeOf<'credentialProfileRef'>().not.toMatchTypeOf<PublicKeys>();
    expectTypeOf<'expectedCredential'>().not.toMatchTypeOf<PublicKeys>();
    expectTypeOf<'reviewIsolation'>().not.toMatchTypeOf<PublicKeys>();
    // The provider's own start input still carries both, for the internal seam.
    expectTypeOf<'credentialProfileRef'>().toMatchTypeOf<
      keyof ProviderSessionStartInput
    >();
    expectTypeOf<'expectedCredential'>().toMatchTypeOf<
      keyof ProviderSessionStartInput
    >();
  });

  it('refuses a command body that names either', () => {
    const base = { threadId: 'thread-1', provider: 'claude' as const };
    const ok: OrchestrationStartSessionInput = base;
    const withProfile: OrchestrationStartSessionInput = {
      ...base,
      // @ts-expect-error A public command cannot select a credential profile.
      credentialProfileRef: 'work',
    };
    const withExpectation: OrchestrationStartSessionInput = {
      ...base,
      // @ts-expect-error A public command cannot state a credential expectation.
      expectedCredential: { profileRef: null },
    };
    expect([ok, withProfile, withExpectation]).toHaveLength(3);
  });
});
