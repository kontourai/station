import type { AuthorityObservation } from '@kontourai/station-contracts/authority-observation';
import type { ReactNode } from 'react';
import { AuthorityPersistenceContext } from '../../../contexts/AuthorityPersistenceContext';

/** A page whose Station has confirmed who is here; without a person, nobody. */
export function ConfirmedPerson({
  person = 'robin',
  station = 'home',
  children,
}: {
  person?: string | null;
  station?: string;
  children: ReactNode;
}) {
  return (
    <AuthorityPersistenceContext.Provider
      value={
        person
          ? {
              status: 'verified',
              namespace: `${station}:${person}`,
              observation: {
                environmentId: station,
                principal: { kind: 'human', id: person },
                grant: { kind: 'operator' },
              } as AuthorityObservation,
            }
          : { status: 'unavailable', namespace: null, observation: null }
      }
    >
      {children}
    </AuthorityPersistenceContext.Provider>
  );
}
