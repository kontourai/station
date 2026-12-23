import { useConnectAndMaterializeEngineMutation } from '@kontourai/station-sdk';
import { useState } from 'react';
import { useHostRequestAuthorityScope } from '../contexts/ApiBaseContext';
import { describeEngineSetupFailure } from '../utils/stationFailure';

/** Home and Engines offer the same one-click Add for a detected registry entry. */
export function useAddFoundEngine(
  hostName: string | undefined,
  refresh: () => void,
) {
  const requestScope = useHostRequestAuthorityScope();
  const mutation = useConnectAndMaterializeEngineMutation({ requestScope });
  const [failure, setFailure] = useState<{
    authorityKey?: string;
    message: string;
  }>();
  const add = (registryId: string, name: string) => {
    if (mutation.isPending) return;
    const authorityKey = requestScope?.authorityKey;
    if (!requestScope?.isCurrent()) {
      setFailure({
        authorityKey,
        message: 'Your access changed. Reopen the engine list.',
      });
      return;
    }
    setFailure(undefined);
    mutation.mutate(registryId, {
      onSuccess: () => {
        if (requestScope.isCurrent()) refresh();
      },
      onError: (error) => {
        if (requestScope.isCurrent())
          setFailure({
            authorityKey,
            message: `${name} couldn't be added. ${describeEngineSetupFailure(error, hostName)}`,
          });
      },
    });
  };
  return {
    add,
    addingId: mutation.isPending ? (mutation.variables ?? null) : null,
    addError:
      failure?.authorityKey === requestScope?.authorityKey
        ? failure?.message
        : undefined,
  };
}
