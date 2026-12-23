import { normalizeACPArgs } from '@kontourai/station-contracts/acp';
import {
  splitACPArgs,
  useCheckACPConnectionMutation,
  useCreateACPConnectionMutation,
  useInstallACPConnectionRegistryEntryMutation,
  useUpdateACPConnectionMutation,
} from '@kontourai/station-sdk';
import { useCallback, useState } from 'react';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import {
  useACPConnectionProbeStatuses,
  useACPConnections,
} from '../../hooks/useACPConnections';
import type { ACPConnectionSetupPanelProps } from './ACPConnectionSetupPanel';
import type { ACPConnectionDraft } from './types';

/**
 * The reads and writes one engine setup needs: the connection list the result
 * is read from, the polled probe status while a first start runs, and the
 * add, install, edit and re-check mutations. One owner per mounted setup, so
 * its pending flags describe that setup only.
 */
export function useACPConnectionSetupOwner(): Pick<
  ACPConnectionSetupPanelProps,
  | 'connections'
  | 'createPending'
  | 'installPending'
  | 'connectionQueryError'
  | 'connectionQueryFetching'
  | 'onAdd'
  | 'onInstallRegistryEntry'
  | 'onRefreshConnections'
  | 'onUpdate'
  | 'onCheck'
  | 'probeStatuses'
  | 'probeStatusesUpdatedAt'
  | 'onFirstContactPendingChange'
> {
  const {
    data: connections = [],
    error,
    isError = false,
    isFetching = false,
    refetch,
  } = useACPConnections();
  const [firstContactPending, setFirstContactPending] = useState(false);
  const { data: probeStatuses, dataUpdatedAt: probeStatusesUpdatedAt } =
    useACPConnectionProbeStatuses(firstContactPending);
  const requestScope = useHostRequestAuthorityScope();
  // First-contact polling refreshes immediately when this callback changes.
  const onRefreshConnections = useCallback(
    () => requestScope?.isCurrent() && refetch(),
    [requestScope, refetch],
  );
  function requireAccess() {
    if (!requestScope?.isCurrent())
      throw new Error('Your access changed. Reopen the engine list.');
  }
  const create = useCreateACPConnectionMutation({ requestScope });
  const install = useInstallACPConnectionRegistryEntryMutation({
    requestScope,
  });
  const update = useUpdateACPConnectionMutation({ requestScope });
  const check = useCheckACPConnectionMutation({ requestScope });
  return {
    connections,
    createPending: create.isPending,
    installPending: install.isPending,
    connectionQueryError: isError ? error : undefined,
    connectionQueryFetching: isFetching,
    onAdd: (draft: ACPConnectionDraft) => {
      requireAccess();
      return create.mutateAsync({ ...draft, args: draft.args ?? undefined });
    },
    onInstallRegistryEntry: (id, confirmCommand) => {
      requireAccess();
      return install.mutateAsync(confirmCommand ? { id, confirmCommand } : id);
    },
    onRefreshConnections,
    // Edit setup saves through PUT, which re-probes and registers on success.
    onUpdate: (id: string, draft: ACPConnectionDraft) => {
      requireAccess();
      const args = normalizeACPArgs(splitACPArgs(draft.args ?? ''));
      return update.mutateAsync({
        id,
        updates: {
          name: draft.name,
          command: draft.command,
          ...(draft.args === null
            ? { argsClearRequested: true }
            : args.length > 0
              ? { args }
              : {}),
          // Sent even when empty: the server reads an empty folder as none
          // and an empty icon as the default, so an edit can clear them.
          icon: draft.icon,
          cwd: draft.cwd,
        },
      });
    },
    onCheck: (id: string) => {
      requireAccess();
      return check.mutateAsync(id);
    },
    probeStatuses,
    probeStatusesUpdatedAt,
    onFirstContactPendingChange: setFirstContactPending,
  };
}
