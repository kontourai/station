import {
  useConnectAndMaterializeEngineMutation,
  useMaterializeEngineAgentMutation,
} from '@kontourai/station-sdk';
import { useState } from 'react';
import { useHostRequestAuthorityScope } from '../contexts/ApiBaseContext';
import {
  connectionAwaitingSignIn,
  describeEngineSetupFailure,
} from '../utils/stationFailure';

/**
 * Home and Engines offer the same one-click Add for a found engine: `add` for a
 * detected registry entry, `addNative` for one Station knows by its program.
 */
export function useAddFoundEngine(
  hostName: string | undefined,
  refresh: () => void,
  /** The engine is saved and only wants its sign-in: that is the next step. */
  onSignInNeeded?: (connectionId: string, name: string) => void,
) {
  const requestScope = useHostRequestAuthorityScope();
  const connect = useConnectAndMaterializeEngineMutation({ requestScope });
  const native = useMaterializeEngineAgentMutation({ requestScope });
  const [failure, setFailure] = useState<{
    authorityKey?: string;
    message: string;
  }>();
  const pending = connect.isPending || native.isPending;
  const start = (
    name: string,
    run: (options: {
      onSuccess: () => void;
      onError: (error: Error) => void;
    }) => void,
    onAdded?: () => void,
  ) => {
    if (pending) return;
    const authorityKey = requestScope?.authorityKey;
    if (!requestScope?.isCurrent()) {
      setFailure({
        authorityKey,
        message: 'Your access changed. Reopen the engine list.',
      });
      return;
    }
    setFailure(undefined);
    run({
      onSuccess: () => {
        if (!requestScope.isCurrent()) return;
        refresh();
        onAdded?.();
      },
      onError: (error) => {
        if (!requestScope.isCurrent()) return;
        const connectionId = connectionAwaitingSignIn(error);
        if (connectionId && onSignInNeeded) {
          refresh();
          onSignInNeeded(connectionId, name);
          return;
        }
        setFailure({
          authorityKey,
          message: `${name} couldn't be added. ${describeEngineSetupFailure(error, hostName)}`,
        });
      },
    });
  };
  return {
    add: (registryId: string, name: string, onAdded?: () => void) =>
      start(name, (options) => connect.mutate(registryId, options), onAdded),
    addNative: (engineId: string, name: string, onAdded?: () => void) =>
      start(
        name,
        (options) => native.mutate({ engineId, explicitAdd: true }, options),
        onAdded,
      ),
    addingId: connect.isPending
      ? (connect.variables ?? null)
      : native.isPending && typeof native.variables === 'object'
        ? native.variables.engineId
        : null,
    addError:
      failure?.authorityKey === requestScope?.authorityKey
        ? failure?.message
        : undefined,
  };
}
