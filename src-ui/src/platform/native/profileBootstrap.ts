import { nativePlatformPromise } from './index';
import { primeNativeNotifications } from './notify';
import {
  beforeNativeStartupDeadline,
  NativeStartupTimeout,
} from './startupDeadline';
import {
  type NativeStationProfileStorage,
  nativeStationProfileStorage,
} from './stationProfileStorage';
import { invokeTauri } from './tauriInvoke';

async function restoreMobileSelection(repository: NativeStationProfileStorage) {
  await beforeNativeStartupDeadline(
    'the saved Station list',
    repository.hydrate(),
  );
  const { deviceSettingsStore } = await beforeNativeStartupDeadline(
    'device settings',
    import('../../lib/device-settings-store'),
  );
  // Rust's active-profile authority is process-local. Restore it before
  // the first health probe without exposing the credential to the renderer.
  try {
    await beforeNativeStartupDeadline(
      'the selected Station',
      deviceSettingsStore.get('openLastStationOnLaunch')
        ? repository.authorizeRememberedProfile()
        : repository.authorizeDefaultProfile(true),
    );
  } catch (error) {
    if (error instanceof NativeStartupTimeout) throw error;
    // An interrupted re-pair can leave the saved Station requiring sign-in.
    // Let the shell open so the user can repair it in Connections.
    console.warn(
      'The launch Station could not be authorized; starting without it.',
      error,
    );
    return 'Station couldn’t reconnect to your saved Station. Open the Station menu to connect this device again.';
  }
}

export async function bootstrapNativeProfiles(isDesktop: boolean) {
  // Each native client owns its selection without changing the shared CLI default.
  const repository = nativeStationProfileStorage(true);
  let recoveryError: string | undefined;
  if (isDesktop) {
    await repository.hydrate();
    const { bootstrapBundledLocalProfile } = await import(
      './bundledLocalProfileBootstrap'
    );
    const result = await bootstrapBundledLocalProfile({
      adapter: await nativePlatformPromise,
      repository,
      invoke: invokeTauri,
    });
    recoveryError = result.recoveryError;
  } else {
    recoveryError = await restoreMobileSelection(repository);
  }

  // On a fresh device, wait for pairing success before prompting for notifications.
  if (repository.hasSavedProfiles()) void primeNativeNotifications();
  return { repository, recoveryError };
}
