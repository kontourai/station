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

const PENDING: Record<Action, string> = {
  check: 'Checking…',
  enable: 'Turning on…',
  disable: 'Turning off…',
};

export const LOCAL_TOOL_SERVER_NOTICE =
  'This program runs on this computer with your access to files and accounts. Run it only if you trust where it came from.';

export function useToolServerActions(
  server: IntegrationViewModel,
  onResult: (result: IntegrationLifecycleResult) => void,
) {
  const check = useReconnectIntegrationMutation();
  const enabled = useSetIntegrationEnabledMutation();
  const [action, setAction] = useState<Action>('check');
  const [confirm, setConfirm] = useState<Action>();
  const write = useConfirmedWrite<Action, IntegrationLifecycleResult>({
    write: async (next) =>
      next === 'check'
        ? check.mutateAsync(
            server.executionReview
              ? { id: server.id, executionReview: server.executionReview }
              : server.id,
          )
        : enabled.mutateAsync({ id: server.id, enabled: next === 'enable' }),
    onSaved: (result) => {
      if (result) onResult(result);
    },
  });

  function run(next: Action) {
    setAction(next);
    void write.run(next);
  }

  function request(next: Action) {
    if (
      next !== 'disable' &&
      (server.transport === 'stdio' || !!server.command) &&
      !server.builtin
    ) {
      setConfirm(next);
    } else {
      run(next);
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
          confirm === 'check' ? 'Run a check?' : 'Turn on this tool server?'
        }
        message={LOCAL_TOOL_SERVER_NOTICE}
        confirmLabel={confirm === 'check' ? 'Run a check' : 'Turn on'}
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
