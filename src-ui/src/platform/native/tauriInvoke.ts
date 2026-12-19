/** The reviewed lazy Tauri command and event boundary shared by native code. */
export async function invokeTauri<T>(
  command: string,
  args?: Record<string, unknown>,
): Promise<T> {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<T>(command, args);
}

/**
 * The shell's IPC channel class, for the shell-owned socket relay
 * (`pinnedSocket.ts`). `new` gives a channel a command can send messages on.
 * It carries no authority: each command still decides what it admits.
 */
export function loadTauriChannel(): Promise<
  typeof import('@tauri-apps/api/core').Channel
> {
  return import('@tauri-apps/api/core').then((core) => core.Channel);
}

/** Listen for a Tauri event; resolves to its unlisten function. */
export async function listenTauri<T>(
  event: string,
  handler: (payload: T) => void,
): Promise<() => void> {
  const { listen } = await import('@tauri-apps/api/event');
  return listen<T>(event, (message) => handler(message.payload));
}

/**
 * Listen for a mobile plugin's own event (`Plugin.trigger` in Swift/Kotlin);
 * resolves to its unregister function. Needs the plugin's
 * `allow-register-listener` permission.
 */
export async function listenTauriPlugin(
  plugin: string,
  event: string,
  handler: () => void,
): Promise<() => void> {
  const { addPluginListener } = await import('@tauri-apps/api/core');
  const listener = await addPluginListener(plugin, event, () => handler());
  return () => {
    void listener.unregister().catch(() => {});
  };
}
