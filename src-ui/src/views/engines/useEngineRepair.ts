import { engineConnectionId } from '@kontourai/station-contracts/agent-identity';
import {
  type ApiRequestScope,
  useReconnectACPConnectionMutation,
  useSmokeAgentConnectionMutation,
  useTestAgentConnectionMutation,
} from '@kontourai/station-sdk';
import { useRef } from 'react';

import type { EngineRepair } from './engine-repair';

/** Runs an engine's repair, from its page, its row and the overview alike. */
export function useEngineRepair(
  requestScope: (ApiRequestScope & { isCurrent(): boolean }) | undefined,
) {
  const reconnect = useReconnectACPConnectionMutation({ requestScope });
  const test = useTestAgentConnectionMutation({ requestScope });
  const check = useSmokeAgentConnectionMutation({ requestScope });
  // Two presses before the button is drawn as busy would send two messages.
  const running = useRef(false);
  return {
    pending: reconnect.isPending || test.isPending || check.isPending,
    failed: reconnect.isError || test.isError || check.isError,
    run(repair: EngineRepair, engine: { id: string; acp: boolean }) {
      if (running.current || !requestScope?.isCurrent()) return;
      running.current = true;
      const done = {
        onSettled: () => {
          running.current = false;
        },
      };
      const id = engineConnectionId(engine.id);
      if (repair === 'check') check.mutate({ id, confirmed: true }, done);
      else if (engine.acp) reconnect.mutate(engine.id, done);
      else test.mutate(id, done);
    },
  };
}
