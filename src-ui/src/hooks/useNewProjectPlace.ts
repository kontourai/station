import type { NewProjectFolder } from '@kontourai/station-contracts/project';
import { getJson, readEnvelopeOrThrow } from '@kontourai/station-sdk';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import type { useHostRequestAuthorityScope } from '../contexts/ApiBaseContext';

/** While a name is typed the line follows it this often, not at every key. */
const FOLLOW_MS = 200;

/** A question that got lost ends, and is asked again until there is an answer. */
const DEADLINE_MS = 10_000;
const ASK_AGAIN_MS = 2_000;
/** A timeout, and too many requests. */
const NOT_NOW = new Set([408, 429]);

/** What the Station said, and whether it is about the name that stands there. */
export type NewProjectPlace = NewProjectFolder & { current: boolean };

/**
 * Where Station would make this Project's folder. It only tells: the Station
 * looks again when it makes the folder. `unanswered` lasts until the first
 * answer, also while the Station can't be reached, so that Create never goes on
 * without the place. An older Station answers that it has none.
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
}): { place?: NewProjectPlace; unanswered: boolean } {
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
  const asking = enabled && scope !== undefined;
  const asked = useQuery({
    queryKey: [
      'new-project-folder',
      scope?.apiBase,
      scope?.authorityKey,
      settled,
    ],
    enabled: asking,
    // Until it answers: the last line stays meanwhile, and nothing flickers.
    retry: true,
    retryDelay: ASK_AGAIN_MS,
    staleTime: 0,
    // The line stays while a name is typed: nothing below it may jump.
    placeholderData: keepPreviousData,
    queryFn: async () => {
      const response = await getJson(
        `${scope!.apiBase}/api/projects/creation-requests?${settled}`,
        { requestScope: scope!, timeoutMs: DEADLINE_MS },
      );
      // An older Station doesn't know the question, and a refusal is an answer
      // too: creating says why itself. "Not now" is neither, so it's asked again.
      const { status } = response;
      if (status >= 400 && status < 500 && !NOT_NOW.has(status)) return null;
      return (
        (await readEnvelopeOrThrow<{ folder?: NewProjectFolder }>(response))
          ?.folder ?? null
      );
    },
  });
  if (!enabled || !asked.data)
    return { unanswered: asking && asked.data === undefined };
  return {
    place: {
      ...asked.data,
      current: search === settled && !asked.isPlaceholderData,
    },
    unanswered: false,
  };
}
