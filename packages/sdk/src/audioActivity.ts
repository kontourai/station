/** Coarse, device-local input use. Neither field establishes a call or its end. */
export interface AudioInputActivity {
  readonly browser: boolean;
  readonly communication: boolean;
}

/** A session begins with a native prompt. No audio samples or app identifiers. */
export interface DeviceAudioActivity {
  watch(
    signal: AbortSignal,
    receive: (activity: AudioInputActivity) => void,
  ): Promise<'denied' | 'stopped' | 'unavailable'>;
}

/** Opt in separately from monitoring, in direct response to a user gesture. */
export interface DeviceNotifications {
  requestPermission(): Promise<boolean>;
  send(input: { title: string; body: string }): Promise<boolean>;
}

/** Optional ports are scoped to the installed bundle's activation lifetime. */
export interface PluginActivationContext {
  readonly apiBase: string;
  readonly audioActivity?: DeviceAudioActivity;
  readonly deviceNotifications?: DeviceNotifications;
}
