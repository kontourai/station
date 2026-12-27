export const RETIRED_FLOW_DEFINITION_ID = 'station-delivery';

export const STANDARD_FLOW_BUILDER_GUIDANCE =
  'Start or bind the standard Flow/Builder lifecycle so the mutation is recorded as audit evidence';

export function isRetiredFlowDefinition(definitionId: string): boolean {
  return definitionId === RETIRED_FLOW_DEFINITION_ID;
}

/** Presentation policy for persisted Flow identities. Stored identifiers stay intact. */
export function flowRunDisplayIdentity(
  definitionId: string,
  runId?: string,
): string {
  if (isRetiredFlowDefinition(definitionId)) return 'Legacy delivery checks';
  return runId ? `${definitionId} · ${runId}` : definitionId;
}

/**
 * Who accepted an exception in Station. Flow keeps this text with the run, in
 * the Project's folder, which can end up in a repository.
 */
export const FLOW_EXCEPTION_ACCEPTED_BY = 'the owner';

/** How long Station tries again to let an accepted exception count. */
export const FLOW_EXCEPTION_CHECK_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * Whether Station still checks a run by itself for an exception that has not
 * counted yet. Only one accepted here, and only for a day: a run somebody gave
 * up long ago must not come back to life unasked.
 */
export function stationChecksException(
  exception: { authority?: string | null; accepted_at?: string | null },
  now: number,
): boolean {
  return (
    exception.authority === FLOW_EXCEPTION_ACCEPTED_BY &&
    now - Date.parse(exception.accepted_at ?? '') <
      FLOW_EXCEPTION_CHECK_WINDOW_MS
  );
}
