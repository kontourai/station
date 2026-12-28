import { afterEach, beforeEach } from 'vitest';
import { registerOperatorOwnerSource } from '../services/identity/operator-owner.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../services/identity/principal-resolver.js';

/**
 * Names the ids a test uses for the Station's owner. A coding engine starts
 * for the owner alone (`engineRunRefusal`), so a test whose user stands for
 * the owner under another id (`'owner'`, `'operator'`) registers it, as the
 * runtime's owner source answers for the owner's own devices. Registered
 * before each test and removed after it; nobody else becomes the owner's.
 *
 * Call it at collection time (module top level or a `describe` body).
 */
export function testUsesOwnerIds(...ids: readonly string[]): void {
  beforeEach(() =>
    registerOperatorOwnerSource({
      isOperatorOwned: (principalId) => ids.includes(principalId),
      operatorOwnedIds: () => [LOCAL_OPERATOR_PRINCIPAL_ID, ...ids],
    }),
  );
  afterEach(() => registerOperatorOwnerSource(undefined));
}
