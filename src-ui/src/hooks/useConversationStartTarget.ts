import { listProjects } from '@kontourai/station-sdk/client';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import {
  GLOBAL_CONTEXT,
  NO_PROJECT_LABEL,
} from '../components/modals/new-chat-modal-utils';
import { useStationConnectionsOptional } from '../connections/StationConnectionsContext';
import type { StationConnection } from '../connections/station-connection';

/** A remote chat chooses the receiver's Project explicitly, never a local slug. */
export function useConversationStartTarget(
  environmentId: string | undefined,
  enabled: boolean,
  purpose: 'new-chat' | 'handoff' = 'new-chat',
) {
  const connections = useStationConnectionsOptional();
  const active = enabled && !!environmentId && environmentId !== 'current';
  const request = useMemo(
    () => ({ environmentId, freshPeer: purpose === 'handoff' }),
    [environmentId, purpose],
  );
  const [attempt, setAttempt] = useState(0);
  const [resolved, setResolved] = useState<{
    request: typeof request;
    connection?: StationConnection;
    error?: unknown;
    source: typeof connections;
  }>();
  useEffect(() => {
    void attempt;
    if (!active || !connections?.remoteEnabled) return;
    let cancelled = false;
    let release = () => {};
    void connections.resolve(request).then(
      (lease) => {
        release = lease.release;
        if (cancelled) {
          release();
          return;
        }
        setResolved({
          request,
          connection: lease.connection,
          source: connections,
        });
      },
      (error) => {
        if (!cancelled) setResolved({ request, error, source: connections });
      },
    );
    return () => {
      cancelled = true;
      release();
    };
  }, [active, connections, request, attempt]);
  const current =
    active && resolved?.request === request && resolved.source === connections
      ? resolved
      : undefined;
  const connection = current?.connection?.isCurrent()
    ? current.connection
    : undefined;
  const scope = useMemo(
    () =>
      connection
        ? { ...connection.requestScope, isCurrent: connection.isCurrent }
        : undefined,
    [connection],
  );
  const apiBase = connection?.targetApiBase;
  const projects = useQuery({
    queryKey: ['conversation-start-projects', apiBase, connection?.runtimeKey],
    enabled: !!scope?.isCurrent(),
    retry: false,
    queryFn: ({ signal }) => {
      if (!scope?.isCurrent())
        throw new Error('Reconnect to the selected Station.');
      return listProjects(apiBase!, { requestScope: scope, signal });
    },
  });
  const [choice, setChoice] = useState<{
    environmentId: string;
    context: string;
  }>();
  const context =
    choice && choice.environmentId === environmentId
      ? choice.context
      : undefined;
  const project = projects.data?.find((entry) => entry.slug === context);
  return {
    active,
    scope,
    connection,
    connectionError: current?.error,
    reconnect: () => setAttempt((value) => value + 1),
    projects,
    context,
    project,
    ready: Boolean(
      connection &&
        connection.capabilities.startChat.state === 'allowed' &&
        (context === GLOBAL_CONTEXT || (projects.isSuccess && !!project)),
    ),
    choose: (value: string) => {
      if (environmentId) setChoice({ environmentId, context: value });
    },
    options: [
      {
        value: GLOBAL_CONTEXT,
        label: NO_PROJECT_LABEL,
        glyph: 'globe' as const,
      },
      ...(projects.data ?? []).map((entry) => ({
        value: entry.slug,
        label: entry.name,
        icon: entry.icon,
        workingDirectory: entry.workingDirectory,
      })),
    ],
  };
}
