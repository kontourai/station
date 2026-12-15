import type {
  SkillExperienceInventoryV1,
  SkillExperienceSessionViewV1,
} from '@kontourai/station-contracts/skill-experience';
import { _getApiBase, _getApiBaseSnapshot } from '../api';
import { StationRequestAuthorityError } from '../client/http';
import { type QueryConfig, useApiQuery } from '../query-core';

async function loadSkillClient() {
  const [apiBase, client] = await Promise.all([
    _getApiBase(),
    import('../client/skill-experiences'),
  ]);
  if (apiBase !== _getApiBaseSnapshot())
    throw new StationRequestAuthorityError();
  return { apiBase, client };
}

export function useSkillExperienceInventoryQuery(
  config?: QueryConfig<SkillExperienceInventoryV1>,
) {
  return useApiQuery(
    ['skills', 'experiences', 'inventory'],
    async (signal) => {
      const { apiBase, client } = await loadSkillClient();
      return client.fetchSkillExperienceInventory(apiBase, { signal });
    },
    config,
  );
}

export function useSkillExperienceSessionQuery(
  threadId: string | null | undefined,
  config?: QueryConfig<SkillExperienceSessionViewV1>,
  cursor?: string,
) {
  return useApiQuery(
    ['skills', 'experiences', 'session', threadId ?? null, cursor ?? null],
    async (signal) => {
      if (!threadId)
        throw new Error(
          'An experience requires its canonical session identity.',
        );
      const { apiBase, client } = await loadSkillClient();
      return client.fetchSkillExperienceSession(apiBase, threadId, cursor, {
        signal,
      });
    },
    { ...config, enabled: Boolean(threadId) && config?.enabled !== false },
  );
}
