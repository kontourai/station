import { currentDeviceNoun } from '@kontourai/station-connect/current-device';
import {
  type IntegrationLifecycleResult,
  type IntegrationViewModel,
  useReconnectIntegrationMutation,
  useSetIntegrationEnabledMutation,
} from '@kontourai/station-sdk';
import { useState } from 'react';
import { ConfirmModal } from '../../components/modals/ConfirmModal';
import { WriteOutcome } from '../../components/WriteOutcome';
import { useConfirmedWrite } from '../../hooks/useConfirmedWrite';

type Action = 'check' | 'enable' | 'disable';
type ActionRequest = { action: Action; executionReview?: string };

const PENDING: Record<Action, string> = {
  check: 'Checking…',
  enable: 'Turning on…',
  disable: 'Turning off…',
};

export function localToolServerNotice(): string {
  return `This program runs ${currentDeviceNoun().onStationComputer} with your access to files and accounts. Run it only if you trust where it came from.`;
}

export function useToolServerActions(
  server: IntegrationViewModel,
  onResult: (result: IntegrationLifecycleResult) => void,
) {
  const check = useReconnectIntegrationMutation();
  const enabled = useSetIntegrationEnabledMutation();
  const [action, setAction] = useState<Action>('check');
  const [confirm, setConfirm] = useState<ActionRequest>();
  const write = useConfirmedWrite<ActionRequest, IntegrationLifecycleResult>({
    write: async ({ action: next, executionReview }) =>
      next === 'check'
        ? check.mutateAsync(
            executionReview ? { id: server.id, executionReview } : server.id,
          )
        : enabled.mutateAsync({
            id: server.id,
            enabled: next === 'enable',
            executionReview: next === 'enable' ? executionReview : undefined,
          }),
    onSaved: (result) => {
      if (result) onResult(result);
    },
  });

  function run(next: ActionRequest) {
    setAction(next.action);
    void write.run(next);
  }

  function request(next: Action) {
    const request = { action: next, executionReview: server.executionReview };
    if (
      next !== 'disable' &&
      (server.transport === 'stdio' || !!server.command) &&
      !server.builtin
    ) {
      setConfirm(request);
    } else {
      run(request);
    }
  }

  return {
    pending: write.pending,
    check: () => request('check'),
    toggle: () => request(server.enabled === false ? 'enable' : 'disable'),
    outcome:
      write.state.kind !== 'idle' && write.state.kind !== 'saved' ? (
        <WriteOutcome
          state={write.state}
          words={{
            pending: PENDING[action],
            done: 'Done',
            notDone: 'Could not apply',
            whether: 'the action finished',
            notFound: 'Station could not find the result.',
          }}
        />
      ) : null,
    confirmation: confirm && (
      <ConfirmModal
        isOpen
        title={
          confirm.action === 'check'
            ? 'Run a check?'
            : 'Turn on this tool server?'
        }
        message={localToolServerNotice()}
        details={
          (server.command || server.source) && (
            <code>{server.command || server.source}</code>
          )
        }
        confirmLabel={confirm.action === 'check' ? 'Run a check' : 'Turn on'}
        variant="warning"
        onCancel={() => setConfirm(undefined)}
        onConfirm={() => {
          setConfirm(undefined);
          run(confirm);
        }}
      />
    ),
  };
}
