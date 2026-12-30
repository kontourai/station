import { currentDeviceNoun } from '@kontourai/station-connect/current-device';
import {
  type IntegrationLifecycleResult,
  type IntegrationViewModel,
} from '@kontourai/station-sdk';
import { useState } from 'react';
import { ConfirmModal } from '../../components/modals/ConfirmModal';
import { SettledOutcome } from '../../components/SettledOutcome';
import {
  type ToolServerAction as Action,
  useToolServerWrite,
} from './useToolServerWrite';

type ActionRequest = { action: Action; server: IntegrationViewModel };

const PENDING: Record<Action, string> = {
  check: 'Running a check…',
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
  const [action, setAction] = useState<Action>('check');
  const [confirm, setConfirm] = useState<ActionRequest>();
  const write = useToolServerWrite(server.id, onResult);

  function run(next: ActionRequest) {
    setAction(next.action);
    void write.run(next);
  }

  function request(next: Action) {
    const request = { action: next, server };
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
        <SettledOutcome
          dismissible
          state={write.state}
          words={{
            pending: PENDING[action],
            still: 'Still working…',
            done: 'Done',
            notDone: 'Could not apply',
            again: 'Try again',
            maybe: 'It may have been applied.',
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
