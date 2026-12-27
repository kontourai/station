import type { NewProjectFolder } from '@kontourai/station-contracts/project';
import { getJson, readEnvelopeOrThrow } from '@kontourai/station-sdk';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import type { useHostRequestAuthorityScope } from '../contexts/ApiBaseContext';

/** How long typing has to stop before Station looks whether a name is free. */
const SETTLE_MS = 250;

/** What the Station said, and whether it is about the name that stands there. */
export type NewProjectPlace = NewProjectFolder & { current: boolean };

/**
 * Where Station would make this Project's folder. It only tells: creating never
 * waits for it, and the Station looks again when it makes the folder.
 */
export function useNewProjectPlace({
  enabled,
  scope,
  name,
  parent,
}: {
  enabled: boolean;
  scope: ReturnType<typeof useHostRequestAuthorityScope>;
  name: string;
  /** Absent: where the last one went. */
  parent?: string;
}): NewProjectPlace | undefined {
  const search = new URLSearchParams({
    name,
    ...(parent ? { parent } : {}),
  }).toString();
  const [settled, setSettled] = useState(search);
  useEffect(() => {
    if (search === settled) return;
    const timer = window.setTimeout(() => setSettled(search), SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [search, settled]);
  const asked = useQuery({
    queryKey: [
      'new-project-folder',
      scope?.apiBase,
      scope?.authorityKey,
      settled,
    ],
    enabled: enabled && scope !== undefined,
    retry: false,
    staleTime: 0,
    // The line stays while a name is typed: nothing below it may jump.
    placeholderData: keepPreviousData,
    queryFn: async () =>
      (
        await readEnvelopeOrThrow<{ folder?: NewProjectFolder }>(
          await getJson(
            `${scope!.apiBase}/api/projects/creation-requests?${settled}`,
            { requestScope: scope! },
          ),
        )
      )?.folder ?? null,
  });
  if (!enabled || !asked.data) return undefined;
  return {
    ...asked.data,
    current: search === settled && !asked.isPlaceholderData,
  };
}
