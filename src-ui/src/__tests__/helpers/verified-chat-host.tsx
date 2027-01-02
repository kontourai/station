import type { ReactNode } from 'react';
import { phoneObservation } from '../../../../tests/helpers/waiting-device';
import { AuthorityPersistenceContext } from '../../contexts/AuthorityPersistenceContext';

const authority = {
  status: 'verified',
  namespace: 'test-station',
  observation: phoneObservation(undefined, { limited: false }),
} as const;

export function VerifiedChatHost({ children }: { children: ReactNode }) {
  return (
    <AuthorityPersistenceContext.Provider value={authority}>
      {children}
    </AuthorityPersistenceContext.Provider>
  );
}
