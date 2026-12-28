import { useModelsQuery } from '@kontourai/station-sdk';
import { useMemo } from 'react';
import { log } from '@/utils/logger';
import { useReadRecently } from '../hooks/useReadRecently';
import { useIsStationMember } from '../hooks/useStationPolicyReadOnly';

interface Model {
  id: string;
  name: string;
  originalId: string;
  isInferenceProfile?: boolean;
  profileType?: string;
}

export function useModels(): Model[] {
  return useModelsCatalog().models;
}

export function useModelsCatalog(): {
  models: Model[];
  isLiveConfirmed: boolean;
  modelsLoading: boolean;
  modelsFetching: boolean;
  modelsFailed: boolean;
} {
  const member = useIsStationMember();
  const {
    data,
    dataUpdatedAt,
    error,
    isFetchedAfterMount,
    isFetching,
    isLoading,
  } = useModelsQuery({ enabled: !member });
  const readRecently = useReadRecently();

  const models = useMemo(() => {
    if (member || !data) return [];

    const processedModels = data
      .filter((m: any) => m.outputModalities.includes('TEXT'))
      .map((m: any) => ({
        id: m.modelId,
        name: m.modelName || m.modelId,
        originalId: m.modelId,
        isInferenceProfile: m.isInferenceProfile || false,
        profileType: m.profileType,
      }));

    // Add suffix to duplicate names
    const nameCounts = new Map<string, number>();
    processedModels.forEach((m: any) => {
      nameCounts.set(m.name, (nameCounts.get(m.name) || 0) + 1);
    });

    processedModels.forEach((m: any) => {
      if (nameCounts.get(m.name)! > 1) {
        const parts = m.originalId.split(':');
        const suffix = parts[parts.length - 1];
        if (suffix && suffix !== '0' && Number.isNaN(Number(suffix))) {
          m.name = `${m.name} (${suffix})`;
        }
      }
    });

    processedModels.sort((a: any, b: any) => a.name.localeCompare(b.name));
    return processedModels;
  }, [data, member]);

  if (!member && error) log.api('Failed to load models:', error);

  return {
    models,
    isLiveConfirmed:
      !member && !error && (isFetchedAfterMount || readRecently(dataUpdatedAt)),
    modelsLoading: !member && isLoading,
    modelsFetching: !member && isFetching,
    modelsFailed: !member && Boolean(error),
  };
}
