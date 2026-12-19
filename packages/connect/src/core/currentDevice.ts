/**
 * The one rule for how copy names the device the person is using right now.
 * Screens never choose "this browser" or "this computer" themselves; they read
 * {@link currentDeviceNoun}.
 *
 * - The phone and tablet apps (the native shell on iOS or Android) say
 *   "this device". There is no browser there, and it may be a tablet.
 * - The desktop app (the native shell on macOS, Windows or Linux) says
 *   "this computer".
 * - A browser tab says "this browser", on any machine: what it keeps (storage,
 *   sign-in, permissions, approval) belongs to that browser.
 * - A native shell whose target is not known yet says "this device".
 *
 * Copy about the Station's host machine reads {@link CurrentDeviceNoun.stationComputer}
 * and its variants. That machine is a computer wherever the copy is read, but
 * only someone who may be sitting at it can call it "this computer": the
 * phone and tablet apps say "the computer Station runs on" instead, as
 * `hostLabel` does for a paired device. The desktop app
 * and a browser tab keep "this computer", the common case of a Station on
 * the same machine.
 *
 * The host shell publishes its platform once, before its first screen
 * renders (`src-ui` does so from `PlatformBootstrap`), so the answer is fixed
 * for the page's life and can be read from render code, event handlers and
 * plain modules alike. Before anything is published, a page inside the
 * native shell reads as an unknown native target and any other page as a
 * browser.
 */

/** The platform facts the rule reads; a `src-ui` `PlatformProfile` fits. */
export interface CurrentDevicePlatform {
  isTauri: boolean;
  isMobile: boolean;
  isDesktop: boolean;
}

export interface CurrentDeviceNoun {
  /** Mid-sentence: "this device", "this computer" or "this browser". */
  noun: 'this device' | 'this computer' | 'this browser';
  /** At the start of a sentence: "This device". */
  sentenceStart: 'This device' | 'This computer' | 'This browser';
  /** Where something is kept or runs: "on this device", "in this browser". */
  location: 'on this device' | 'on this computer' | 'in this browser';
  /** The Station's host machine, mid-sentence: "this computer". */
  stationComputer: 'this computer' | 'the computer Station runs on';
  /** The Station's host machine at the start of a sentence. */
  stationComputerStart: 'This computer' | 'The computer Station runs on';
  /** Something on the Station's host machine: "on this computer". */
  onStationComputer: 'on this computer' | 'on the computer Station runs on';
}

const AT_THE_STATION = {
  stationComputer: 'this computer',
  stationComputerStart: 'This computer',
  onStationComputer: 'on this computer',
} as const;
const AWAY_FROM_THE_STATION = {
  stationComputer: 'the computer Station runs on',
  stationComputerStart: 'The computer Station runs on',
  onStationComputer: 'on the computer Station runs on',
} as const;

const DEVICE: CurrentDeviceNoun = {
  noun: 'this device',
  sentenceStart: 'This device',
  location: 'on this device',
  ...AWAY_FROM_THE_STATION,
};
const COMPUTER: CurrentDeviceNoun = {
  noun: 'this computer',
  sentenceStart: 'This computer',
  location: 'on this computer',
  ...AT_THE_STATION,
};
const BROWSER: CurrentDeviceNoun = {
  noun: 'this browser',
  sentenceStart: 'This browser',
  location: 'in this browser',
  ...AT_THE_STATION,
};

let published: CurrentDevicePlatform | null = null;

/** Tauri's own runtime marker, as `ConnectionsProvider` reads it. */
function insideNativeShell(): boolean {
  return (
    typeof window !== 'undefined' &&
    Object.getOwnPropertyDescriptor(window, '__TAURI_INTERNALS__') !== undefined
  );
}

/** Called by the host shell once its platform is known. */
export function publishCurrentDevicePlatform(
  platform: CurrentDevicePlatform,
): void {
  published = {
    isTauri: platform.isTauri,
    isMobile: platform.isMobile,
    isDesktop: platform.isDesktop,
  };
}

/** How copy names the device the person is using now. */
export function currentDeviceNoun(): CurrentDeviceNoun {
  const platform = published ?? {
    isTauri: insideNativeShell(),
    isMobile: false,
    isDesktop: false,
  };
  if (!platform.isTauri) return BROWSER;
  if (platform.isDesktop && !platform.isMobile) return COMPUTER;
  return DEVICE;
}
