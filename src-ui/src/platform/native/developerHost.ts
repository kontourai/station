import { invokeTauri } from './tauriInvoke';

export type DeveloperHostChannel = 'stable' | 'nightly';
export type DeveloperHostSource =
  | 'verified-pointer'
  | 'pinned-version'
  | 'local-checkout';

export type DeveloperHostSelection =
  | { source: 'channel'; channel: DeveloperHostChannel }
  | {
      source: 'pinned-version';
      channel: DeveloperHostChannel;
      version: string;
    }
  | { source: 'local-checkout'; checkout: string };

export interface DeveloperHostState {
  enabled: boolean;
  selection: DeveloperHostSelection | null;
  running: {
    source: DeveloperHostSource;
    channel: string | null;
    version: string | null;
    verified: boolean;
    launcherProtocol: { min: number; max: number } | null;
    minClientProtocol: number | null;
  } | null;
  label: string | null;
  appChannel: string;
  supervisor: 'app' | 'service' | 'none';
  appLauncherProtocol: number;
  appClientProtocol: number;
  restartRequired: boolean;
}

export type DeveloperHostAction =
  | { action: 'status' | 'enable' | 'disable' | 'reset' | 'restart' }
  | { action: 'local-checkout' }
  | { action: 'channel'; channel: DeveloperHostChannel }
  | { action: 'version'; channel: DeveloperHostChannel; version: string };

function isState(value: unknown): value is DeveloperHostState {
  if (!value || typeof value !== 'object') return false;
  const state = value as Partial<DeveloperHostState>;
  return (
    typeof state.enabled === 'boolean' &&
    typeof state.restartRequired === 'boolean' &&
    typeof state.appChannel === 'string' &&
    typeof state.appClientProtocol === 'number' &&
    typeof state.appLauncherProtocol === 'number'
  );
}

export const UNVERIFIED_HOST_LABEL = 'Local checkout (unverified)';

/**
 * Whether this app is running an unverified local-checkout host. The shell
 * answers whatever the Developer tools setting is, with only a fixed label.
 * Builds without the command, and any other answer, read as no.
 */
export async function unverifiedHostRunning(): Promise<boolean> {
  try {
    return (
      (await invokeTauri<unknown>('desktop_unverified_host')) ===
      UNVERIFIED_HOST_LABEL
    );
  } catch {
    return false;
  }
}

// The shell owns the gate, the folder picker and every confirmation. Only a
// channel and a version string cross this boundary; never a path or URL.
export async function developerHost(
  request: DeveloperHostAction,
): Promise<DeveloperHostState | null> {
  const value = await invokeTauri<unknown>('desktop_developer_host', {
    action: request.action,
    channel: 'channel' in request ? request.channel : null,
    version: 'version' in request ? request.version : null,
  });
  if (value === null) return null;
  if (!isState(value))
    throw new Error('Station could not read the developer host state.');
  return value;
}
