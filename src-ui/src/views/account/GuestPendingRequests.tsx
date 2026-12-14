import type { SharedTaskIdentity } from '@kontourai/station-contracts/task-room-work';
import {
  fetchPendingSharedTaskRoomRequests,
  type PendingSharedTaskRoomRequest,
  withdrawPendingSharedTaskRoomRequest,
} from '@kontourai/station-sdk/client';
import { useQuery } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { Button } from '../../components/Button';
import { StatusChip } from '../../components/StatusChip';
import type { GuestAgentRead } from './GuestTaskAgent';

const labels = {
  waiting: 'Waiting to start',
  placing: 'Starting',
  unconfirmed: 'Awaiting confirmation',
};

// The journal is authoritative after navigation. Do not persist prompts or
// reconstruct a retry from a status record.
export function GuestPendingRequests({
  apiBase,
  principalId,
  task,
  read,
  id,
  open,
  localOperation,
}: {
  apiBase: string;
  principalId: string;
  task: SharedTaskIdentity;
  read: GuestAgentRead;
  id: string;
  open: boolean;
  localOperation?: string;
}) {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const withdrawing = useRef(false);
  const requests = useQuery({
    queryKey: ['guest-agent-incomplete', id],
    enabled: open,
    retry: false,
    gcTime: 0,
    queryFn: ({ signal }) =>
      read(
        signal,
        (options) =>
          fetchPendingSharedTaskRoomRequests(
            apiBase,
            task,
            principalId,
            options,
          ),
        true,
      ),
    refetchInterval: (query) =>
      query.state.data?.some((row) => row.operationId !== localOperation)
        ? 5000
        : false,
  });
  async function withdraw(row: PendingSharedTaskRoomRequest) {
    if (withdrawing.current) return;
    withdrawing.current = true;
    setBusy(true);
    setNotice('');
    try {
      const result = await read(
        undefined,
        (options) =>
          withdrawPendingSharedTaskRoomRequest(
            apiBase,
            task,
            principalId,
            row,
            options,
          ),
        true,
      );
      setNotice(
        result.kind === 'withdrawn'
          ? 'Request withdrawn'
          : result.kind === 'not-sent'
            ? 'Request changed. Check its status.'
            : 'Withdrawal unconfirmed',
      );
      await requests.refetch();
    } catch {
      setNotice('Couldn’t check this request.');
    } finally {
      withdrawing.current = false;
      setBusy(false);
    }
  }

  if (!open) return null;
  const rows = requests.isSuccess
    ? requests.data.filter((row) => row.operationId !== localOperation)
    : [];
  return (
    <>
      {requests.isError && (
        <Button variant="ghost" onClick={() => void requests.refetch()}>
          Retry requests
        </Button>
      )}
      {rows.map((row, index) => (
        <div
          key={row.operationId}
          className="guest-agent__row guest-agent__actions"
        >
          <strong>{row.agentId}</strong>
          <span>{row.modelId}</span>
          <StatusChip role="status">{labels[row.state]}</StatusChip>
          {row.state === 'waiting' && (
            <Button
              aria-label={`Withdraw earlier request ${index + 1} for ${row.agentId}`}
              disabled={busy || requests.isFetching}
              onClick={() => void withdraw(row)}
            >
              Withdraw
            </Button>
          )}
        </div>
      ))}
      {notice && <p role="status">{notice}</p>}
    </>
  );
}
