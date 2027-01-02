import {
  type IntegrationLifecycleResult,
  type IntegrationViewModel,
  useIntegrationQuery,
  useIntegrationsQuery,
  useReconnectIntegrationMutation,
  useSetIntegrationEnabledMutation,
} from '@kontourai/station-sdk';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useSettledWrite } from '../../hooks/useSettledWrite';

export type ToolServerAction = 'check' | 'enable' | 'disable';

interface Request {
  action: ToolServerAction;
  server: IntegrationViewModel;
  observed?: IntegrationViewModel;
}

/** Checking and switching can both start a program. Never repeat either one. */
export function useToolServerWrite(
  id: string | undefined,
  onResult: (result: IntegrationLifecycleResult) => void,
) {
  const scope = useHostRequestAuthorityScope();
  const check = useReconnectIntegrationMutation();
  const enabled = useSetIntegrationEnabledMutation();
  const detail = useIntegrationQuery(id, { enabled: false });
  const list = useIntegrationsQuery({ enabled: false });
  return useSettledWrite<Request, IntegrationLifecycleResult>({
    write: ({ action, server: { id, executionReview } }) =>
      action === 'check'
        ? check.mutateAsync(executionReview ? { id, executionReview } : id)
        : enabled.mutateAsync({
            id,
            enabled: action === 'enable',
            executionReview: action === 'enable' ? executionReview : undefined,
          }),
    isCurrent: scope?.isCurrent,
    readBack: async (request) => {
      const { server, action } = request;
      if (server.id !== id) return 'unknown';
      const [saved, running] = await Promise.all([
        detail.refetch(),
        list.refetch(),
      ]);
      if (saved.isError || running.isError || !scope?.isCurrent())
        return 'unknown';
      const now = saved.data;
      const live = running.data?.find((row) => row.id === server.id);
      if (!now || !live || now.id !== server.id) return 'unknown';
      // The review expires on restart. The installation id survives one.
      if (
        server.instanceId
          ? now.instanceId !== server.instanceId
          : server.executionReview &&
            now.executionReview !== server.executionReview
      )
        return 'untellable';
      if (action === 'check') {
        if (
          !now.probe?.checkedAt ||
          (server.probe &&
            !(
              Date.parse(now.probe.checkedAt) >
              Date.parse(server.probe.checkedAt)
            ))
        )
          return 'absent';
      } else {
        const wanted = action === 'enable';
        if (now.enabled !== wanted) return 'absent';
        // A saved switch alone doesn't prove the runtime picked it up.
        if (live.enabled !== wanted || live.connected !== wanted)
          return 'untellable';
      }
      request.observed = now;
      return 'applied';
    },
    onSaved: (result, request) => {
      const current = result ?? request.observed;
      if (current && request.server.id === id) onResult(current);
    },
    what: ({ server }) => `The change to ${server.displayName ?? server.id}`,
    verb: 'applied',
  });
}
