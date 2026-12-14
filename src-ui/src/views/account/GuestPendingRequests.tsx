import type {
  SharedResultRef,
  SharedTaskIdentity,
  SharedWorkState,
} from '@kontourai/station-contracts/task-room-work';
import {
  fetchPendingSharedTaskRoomRequests,
  type PendingSharedTaskRoomRequest,
  withdrawPendingSharedTaskRoomRequest,
} from '@kontourai/station-sdk/client';
import { useQuery } from '@tanstack/react-query';
import { type ReactNode, useRef, useState } from 'react';
import { ActionRow } from '../../components/ActionRow';
import { Button } from '../../components/Button';
import { StatusSummary } from '../../components/StatusSummary';
import { ErrorState, SkeletonBlock } from '../../components/state';
import type { GuestAgentRead } from './GuestTaskAgent';

const labels = {
  waiting: 'Waiting to start',
  placing: 'Starting',
  placed: 'Request processed',
  refused: 'Request declined',
  withdrawn: 'Request withdrawn',
  unconfirmed: 'Answer unconfirmed',
};

// Station creates v4 operation IDs. Other SDK clients may use private text.
function requestCode(operationId: string) {
  return /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(
    operationId,
  )
    ? operationId.slice(0, 8).toUpperCase()
    : undefined;
}

type AnswerNumber = (reference: SharedResultRef) => number | undefined;

export function GuestRequestRow({
  agentId,
  modelId,
  operationId,
  target,
  answerNumber,
  state,
  uncertain,
  check,
  action,
  code = requestCode(operationId) ?? '1',
}: {
  agentId: string;
  modelId: string;
  operationId: string;
  target: PendingSharedTaskRoomRequest['target'];
  answerNumber: AnswerNumber;
  state?: SharedWorkState;
  uncertain?: 'send' | 'withdraw';
  check?: ReactNode;
  action?: (name: string) => ReactNode;
  code?: string;
}) {
  const number = typeof target === 'object' && answerNumber(target);
  const subject = number
    ? `Answer ${number}`
    : target === 'new-thread'
      ? 'New question'
      : 'Follow-up';
  const name = `${subject} · #${code}`;
  const label = state
    ? labels[state]
    : uncertain === 'withdraw'
      ? 'Withdrawal unconfirmed'
      : 'Request unconfirmed';
  return (
    <fieldset aria-label={name} className="guest-agent__request">
      <StatusSummary
        compact
        title={
          <>
            {subject} <span className="guest-agent__code">· #{code}</span>
            <span className="guest-agent__model">
              {agentId} · {modelId}
            </span>
            {state === 'unconfirmed' && (
              <span className="guest-agent__model">
                Station won’t resend this request.
              </span>
            )}
          </>
        }
        badge={{
          label,
          tone:
            !state || state === 'unconfirmed'
              ? 'caution'
              : state === 'placing'
                ? 'active'
                : 'neutral',
        }}
        action={
          (check || action) && (
            <ActionRow
              className="guest-agent__actions"
              overflowLabel="More request actions"
              secondary={check}
              primary={action?.(name)}
            />
          )
        }
      />
    </fieldset>
  );
}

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
  answerNumber,
}: {
  apiBase: string;
  principalId: string;
  task: SharedTaskIdentity;
  read: GuestAgentRead;
  id: string;
  open: boolean;
  localOperation?: string;
  answerNumber: AnswerNumber;
}) {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const withdrawing = useRef(false);
  // A refresh can reorder the list or remove a withdrawn item. Never reuse
  // its fallback label for a different request in the same visit.
  const ordinals = useRef(new Map<string, number>());
  const requests = useQuery({
    queryKey: ['guest-agent-incomplete', id],
    enabled: open,
    retry: false,
    gcTime: 0,
    queryFn: async ({ signal }) => {
      const rows = await read(
        signal,
        (options) =>
          fetchPendingSharedTaskRoomRequests(
            apiBase,
            task,
            principalId,
            options,
          ),
        true,
      );
      const seen = ordinals.current;
      return rows.map((row) => {
        const ordinal = seen.get(row.operationId) ?? seen.size + 1;
        seen.set(row.operationId, ordinal);
        return { row, ordinal };
      });
    },
    refetchInterval: (query) =>
      query.state.data?.some(({ row }) => row.operationId !== localOperation)
        ? 5000
        : false,
  });
  async function withdraw(row: PendingSharedTaskRoomRequest, code: string) {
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
      const message =
        result.kind === 'withdrawn'
          ? 'Request withdrawn'
          : result.kind === 'not-sent'
            ? 'Request changed. Check its status.'
            : 'Withdrawal unconfirmed';
      setNotice(`${message} · #${code}`);
      await requests.refetch();
    } catch {
      setNotice(`Couldn’t check request #${code}.`);
    } finally {
      withdrawing.current = false;
      setBusy(false);
    }
  }

  if (!open) return null;
  const rows = requests.isSuccess
    ? requests.data.filter(({ row }) => row.operationId !== localOperation)
    : [];
  const used = new Set([localOperation && requestCode(localOperation)]);
  return (
    <>
      {requests.isPending && <SkeletonBlock label="Checking requests" />}
      {requests.isError && (
        <ErrorState
          variant="compact"
          title="Couldn’t check earlier requests"
          action={
            <Button
              aria-label="Retry earlier requests"
              pending={requests.isFetching}
              onClick={() => void requests.refetch()}
            >
              Retry
            </Button>
          }
        />
      )}
      {rows.map(({ row, ordinal }) => {
        const prefix = requestCode(row.operationId);
        const code = prefix && !used.has(prefix) ? prefix : String(ordinal);
        used.add(code);
        return (
          <GuestRequestRow
            key={row.operationId}
            {...row}
            code={code}
            answerNumber={answerNumber}
            action={
              row.state === 'waiting'
                ? (name) => (
                    <Button
                      aria-label={`Withdraw ${name}`}
                      disabled={busy || requests.isFetching}
                      onClick={() => void withdraw(row, code)}
                    >
                      Withdraw
                    </Button>
                  )
                : undefined
            }
          />
        );
      })}
      {notice && <p role="status">{notice}</p>}
    </>
  );
}
