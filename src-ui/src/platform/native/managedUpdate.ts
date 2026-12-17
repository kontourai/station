import { invokeTauri, listenTauri } from './tauriInvoke';

export interface ManagedUpdateView {
  sequence: number;
  policy: 'disabled' | 'idle' | 'ask';
  supported: boolean;
  canReview?: boolean;
  continuing?: boolean;
  canUpdateAll?: boolean;
  current: string | null;
  version: string | null;
  turns: number | null;
  error: string | null;
  state:
    | 'idle'
    | 'checking'
    | 'downloading'
    | 'ready'
    | 'retry'
    | 'waiting'
    | 'review-requested'
    | 'reviewing'
    | 'restarting'
    | 'current'
    | 'app-first'
    | 'incompatible'
    | 'rolled-back'
    | 'updated'
    | 'failed';
}

export type ManagedUpdateAction =
  | 'enable'
  | 'ask'
  | 'disable'
  | 'check'
  | 'apply'
  | 'review'
  | 'confirm'
  | 'cancel';

export function observeManagedUpdates(
  accept: (view: ManagedUpdateView) => void,
) {
  return listenTauri('station://managed-update', accept);
}

export function readManagedUpdate() {
  return invokeTauri<ManagedUpdateView | null>('managed_host_update', {
    action: 'status',
  });
}

// The renderer can refer only to the exact snapshot the person saw.
// Release addresses, install paths, and offer identifiers stay native.
export function requestManagedUpdate(
  action: ManagedUpdateAction,
  sequence: number,
) {
  return invokeTauri<ManagedUpdateView | null>('managed_host_update', {
    action,
    sequence,
  });
}
