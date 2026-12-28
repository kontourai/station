import { useSyncExternalStore } from 'react';
import { deviceSettingsStore } from '../../lib/device-settings-store';

export const DEFAULT_REPLY_SIGNATURE = {
  model: true,
  cost: true,
  estimates: true,
  duration: true,
  tokens: false,
  time: false,
};

const getReplySignature = () => deviceSettingsStore.get('replySignature');

export function useReplySignature() {
  return useSyncExternalStore(
    deviceSettingsStore.subscribe,
    getReplySignature,
    getReplySignature,
  );
}
