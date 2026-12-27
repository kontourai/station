import type { NewProjectFolder } from '@kontourai/station-contracts/project';
import { getJson, readEnvelopeOrThrow } from '@kontourai/station-sdk';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import type { useHostRequestAuthorityScope } from '../contexts/ApiBaseContext';

/** While a name is typed the line follows it this often, not at every key. */
const FOLLOW_MS = 200;

/** What the Station said, and whether it is about the name that stands there. */
export type NewProjectPlace = NewProjectFolder & { current: boolean };

/**
 * Where Station would make this Project's folder. It only tells: the Station
 * looks again when it makes the folder. `waiting` lasts until the first
 * answer, so that Create can pass on the place; an older Station has none.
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
  /** Absent: where the last one went. Empty: Station's own folder. */
  parent?: string;
}): { place?: NewProjectPlace; waiting: boolean } {
  const search = new URLSearchParams({
    name,
    ...(parent === undefined ? {} : { parent }),
  }).toString();
  const [settled, setSettled] = useState(search);
  const latest = useRef(search);
  useEffect(() => {
    latest.current = search;
  }, [search]);
  // Another key doesn't start the wait again, or the line would stand still
  // until typing stops.
  const behind = search !== settled;
  useEffect(() => {
    if (!behind) return;
    const timer = window.setTimeout(
      () => setSettled(latest.current),
      FOLLOW_MS,
    );
    return () => window.clearTimeout(timer);
  }, [behind]);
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
  if (!enabled || !asked.data) return { waiting: enabled && asked.isLoading };
  return {
    place: {
      ...asked.data,
      current: search === settled && !asked.isPlaceholderData,
    },
    waiting: false,
  };
}
