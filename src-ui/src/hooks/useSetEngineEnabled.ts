import type { AgentConnectionView } from '@kontourai/station-contracts/tool';
import {
  useSaveAgentConnectionMutation,
  useUpdateACPConnectionMutation,
} from '@kontourai/station-sdk';
import { useRef, useState } from 'react';
import { engineSettingsForSave } from '../utils/engineSettingsForSave';
import { useACPConnections } from './useACPConnections';

type EngineSwitchTarget =
  | AgentConnectionView
  | { id: string; unregistered: true };

export function useSetEngineEnabled() {
  const { data: acp = [] } = useACPConnections();
  const save = useSaveAgentConnectionMutation();
  const update = useUpdateACPConnectionMutation();
  const inFlight = useRef<string | null>(null);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [error, setError] = useState<{ id: string; cause: unknown } | null>(
    null,
  );

  async function setEnabled(connection: EngineSwitchTarget, enabled: boolean) {
    if (inFlight.current) return;
    const { id } = connection;
    inFlight.current = id;
    setPendingId(id);
    setError(null);

    const updateAcp = () => update.mutateAsync({ id, updates: { enabled } });
    try {
      const saved = await (async () => {
        if (
          'unregistered' in connection ||
          acp.some((item) => item.id === id && item.source !== 'plugin')
        )
          return updateAcp();

        try {
          return await save.mutateAsync({
            connection: {
              ...connection,
              enabled,
              config: engineSettingsForSave(connection.config),
            },
            isNew: false,
          });
        } catch (error) {
          if ((error as { code?: string }).code !== 'use_engine_route')
            throw error;
          return updateAcp();
        }
      })();
      if (saved?.enabled !== enabled) {
        throw new Error(`The engine is still ${enabled ? 'off' : 'on'}.`);
      }
    } catch (cause) {
      setError({ id, cause });
    } finally {
      inFlight.current = null;
      setPendingId(null);
    }
  }

  return { setEnabled, pendingId, error };
}
