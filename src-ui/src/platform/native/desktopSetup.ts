import { useEffect, useState } from 'react';
import { invokeTauri } from './tauriInvoke';

export type DesktopSetupState = 'welcome' | 'skipped' | 'disabled' | 'ready';
type SetupAction =
  | 'status'
  | 'enable'
  | 'disable'
  | 'skip'
  | 'install'
  | 'restart';

// The shell supplies the channel, installation root, policy and consent
// prompt. No URL, command line or Station credential crosses this boundary.
export async function desktopSetup(
  action: SetupAction,
): Promise<DesktopSetupState | null> {
  const value = await invokeTauri<unknown>('desktop_setup', { action });
  switch (value) {
    case 'welcome':
    case 'skipped':
    case 'disabled':
    case 'ready':
      return value;
    case 'unavailable':
      return null;
    default:
      throw new Error('Station could not read the desktop setup state.');
  }
}

export function useDesktopSetup(isDesktop: boolean) {
  const [state, setState] = useState<DesktopSetupState | null>();
  useEffect(() => {
    if (!isDesktop) return;
    let current = true;
    void desktopSetup('status').then(
      (value) => {
        if (current) setState(value);
      },
      // Older clients have no setup command. Keep remote pairing available.
      () => {
        if (current) setState(null);
      },
    );
    return () => {
      current = false;
    };
  }, [isDesktop]);
  return [isDesktop ? state : null, setState] as const;
}
