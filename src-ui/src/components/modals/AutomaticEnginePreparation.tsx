import { engineDisplayLabel } from '@kontourai/station-contracts/engine-display';
import {
  useConnectAndMaterializeEngineMutation,
  useMaterializeEngineAgentMutation,
} from '@kontourai/station-sdk';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import type { AgentData } from '../../contexts/AgentsContext';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useSystemStatus } from '../../hooks/useSystemStatus';
import { userFacingErrorMessage } from '../../utils/errorText';
import { describeEngineSetupFailure } from '../../utils/stationFailure';
import {
  buildFirstRunEngineOptions,
  isEngineStillStarting,
} from '../first-run/first-run-engines';
import { ErrorState, SkeletonList } from '../state';

/**
 * The failure the new-chat dialog shows. A still-starting app from the same
 * pass is kept beside it: it is the one that may still work.
 */
export function preparationFeedbackText(
  failure: string,
  startingNotice?: string,
): string {
  return startingNotice ? `${failure} ${startingNotice}` : failure;
}

export function AutomaticEnginePreparation({
  agents,
  refresh,
  onComplete,
  onStart,
  isCurrent,
}: {
  agents: AgentData[];
  refresh: () => Promise<void>;
  /**
   * `startingNotice`: an app whose first start is still running on the
   * server. Not a failure, so it never arrives as `failure`.
   */
  onComplete: (
    engineId?: string,
    failure?: string,
    startingNotice?: string,
  ) => void;
  onStart: () => void;
  isCurrent: () => boolean;
}) {
  const status = useSystemStatus();
  const requestScope = useHostRequestAuthorityScope();
  const connect = useConnectAndMaterializeEngineMutation({ requestScope });
  const materialize = useMaterializeEngineAgentMutation({ requestScope });
  const attempted = useRef(false);
  const active = useRef(true);
  const [error, setError] = useState<string | null>(null);
  // The engine Station was setting up when it failed, to name in the title.
  const [engineName, setEngineName] = useState<string | undefined>();
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const prepare = useEffectEvent(async () => {
    const current = () =>
      active.current && isCurrent() && requestScope?.isCurrent();
    const candidates = buildFirstRunEngineOptions({
      engines: status.data?.externalEngines ?? [],
      agents,
    }).filter(
      (option) =>
        option.state === 'available' || option.state === 'detected_connect',
    );
    let lastEngine: string | undefined;
    let failureMessage: string | undefined;
    let startingNotice: string | undefined;
    for (const candidate of candidates) {
      if (!current()) return;
      lastEngine = candidate.engineId;
      setEngineName(
        engineDisplayLabel(candidate.engineId) ?? candidate.engineId,
      );
      try {
        const result = candidate.registryEntryId
          ? await connect.mutateAsync(candidate.registryEntryId)
          : candidate.engineConnectionId
            ? await materialize.mutateAsync(candidate.engineConnectionId)
            : undefined;
        if (!current()) return;
        if (result) {
          await refresh();
          if (current()) {
            if (result.warnings?.length)
              onComplete(lastEngine, result.warnings.join('\n'));
            else onComplete(lastEngine);
          }
          return;
        }
      } catch (failure) {
        if (!current()) return;
        if (isEngineStillStarting(failure)) {
          startingNotice = userFacingErrorMessage(failure);
        } else {
          failureMessage = describeEngineSetupFailure(failure);
        }
      }
    }
    if (!current()) return;
    await refresh();
    if (current()) onComplete(lastEngine, failureMessage, startingNotice);
  });
  useEffect(() => {
    if (
      attempted.current ||
      !requestScope?.isCurrent() ||
      !isCurrent() ||
      status.isLoading ||
      status.isFetching ||
      !status.data
    )
      return;
    attempted.current = true;
    onStart();
    void prepare().catch((failure) => {
      if (active.current && isCurrent() && requestScope.isCurrent())
        setError(userFacingErrorMessage(failure));
    });
  }, [
    status.data,
    status.isLoading,
    status.isFetching,
    isCurrent,
    onStart,
    requestScope,
  ]);
  if (!requestScope)
    return (
      <ErrorState
        variant="compact"
        title="Your access changed. Reopen New chat."
      />
    );
  if (status.error || error)
    return (
      <ErrorState
        variant="compact"
        title={
          engineName
            ? `Station couldn't set up ${engineName}`
            : "Station couldn't set up an engine"
        }
        description={error ?? userFacingErrorMessage(status.error)}
      />
    );
  return <SkeletonList count={1} label="Finding a working AI app" />;
}
