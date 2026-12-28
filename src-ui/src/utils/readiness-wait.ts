/**
 * The words while an engine or provider has not answered Station yet, for an
 * Agent on it and for its own row alike. `undefined` once Station knows.
 * It is no refusal: Station finishes the check when somebody uses it.
 */
export function waitLabel(row: {
  readiness?: 'checking' | 'no-answer';
}): 'Checking…' | 'No answer yet' | undefined {
  if (row.readiness === 'checking') return 'Checking…';
  return row.readiness === 'no-answer' ? 'No answer yet' : undefined;
}

/**
 * Whether something may be started on this connection: it is on, and either
 * ready or still being asked. The server has the last word at the start.
 */
export function connectionMayStart(connection: {
  enabled: boolean;
  status?: string;
  readiness?: 'checking' | 'no-answer';
}): boolean {
  return (
    connection.enabled &&
    (connection.status === 'ready' || connection.readiness !== undefined)
  );
}

/** Whether work may be handed to this Agent; Station asks its engine first. */
export function mayTakeWork(target: {
  ready: boolean;
  readiness?: 'checking' | 'no-answer';
}): boolean {
  return target.ready || target.readiness !== undefined;
}

/** A provider or engine whose models Station does not have yet. */
export interface StillAnswering {
  id: string;
  name: string;
  /** Station waited for it and goes on asking. */
  noAnswer: boolean;
}

/**
 * Whose models may still come. Until they have, a model that is not in a list
 * is not missing. An engine can be ready first and tell its models later: its
 * catalog is then absent, which is not an empty one.
 */
export function stillAnswering(
  connections: readonly {
    id: string;
    name: string;
    kind: string;
    type: string;
    enabled: boolean;
    status: string;
    readiness?: 'checking' | 'no-answer';
    runtimeCatalog?: unknown;
  }[],
): StillAnswering[] {
  return connections
    .filter(
      (connection) =>
        connection.enabled &&
        (connection.readiness !== undefined ||
          (connection.kind === 'agent' &&
            connection.type !== 'acp' &&
            connection.status === 'ready' &&
            connection.runtimeCatalog === undefined)),
    )
    .map(({ id, name, readiness }) => ({
      id,
      name,
      noAnswer: readiness === 'no-answer',
    }));
}
