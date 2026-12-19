import type {
  AudioInputActivity,
  DeviceAudioActivity,
  DeviceNotifications,
} from '@kontourai/station-sdk';
import commands from './nativeCommandContract.json';
import { invokeTauri } from './tauriInvoke';

function readActivity(value: unknown): AudioInputActivity | undefined {
  if (!value || typeof value !== 'object') return;
  const { browser, communication } = value as Partial<AudioInputActivity>;
  if (typeof browser === 'boolean' && typeof communication === 'boolean')
    return { browser, communication };
}

function nextSample(signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    function finish() {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      resolve();
    }
    const timer = setTimeout(finish, 2000);
    signal.addEventListener('abort', finish, { once: true });
    if (signal.aborted) finish();
  });
}

function request(command: 'start' | 'sample' | 'stop', token?: string) {
  return invokeTauri<unknown>(commands.audioActivity.name, {
    request: { action: command, ...(token ? { token } : {}) },
  });
}

export function createActivityPorts(lifetime: AbortSignal): {
  audioActivity: DeviceAudioActivity;
  deviceNotifications: DeviceNotifications;
} {
  let permitted = false;
  return {
    audioActivity: {
      async watch(signal, receive) {
        const closed = AbortSignal.any([lifetime, signal]);
        if (closed.aborted) return 'stopped';
        let token: string | undefined;
        try {
          const grant = await request('start');
          if (grant === null) return 'denied';
          if (typeof grant !== 'string' || !/^[0-9a-f-]{36}$/.test(grant))
            return 'unavailable';
          token = grant;
          while (!closed.aborted) {
            const sample = readActivity(await request('sample', token));
            if (closed.aborted) break;
            if (!sample) return 'unavailable';
            receive(sample);
            await nextSample(closed);
          }
          return 'stopped';
        } catch {
          return closed.aborted ? 'stopped' : 'unavailable';
        } finally {
          if (token) await request('stop', token).catch(() => {});
        }
      },
    },
    deviceNotifications: {
      async requestPermission() {
        if (lifetime.aborted) return false;
        // Import the notification API here rather than the shared notify
        // module: a startup-chunk import from this lazy chunk reorders the
        // startup chunk's exports and grows Cold Home.
        try {
          const { isPermissionGranted, requestPermission } = await import(
            '@tauri-apps/plugin-notification'
          );
          permitted =
            (await isPermissionGranted()) ||
            (await requestPermission()) === 'granted';
        } catch {
          permitted = false;
        }
        return permitted && !lifetime.aborted;
      },
      async send({ title, body }) {
        if (
          !permitted ||
          lifetime.aborted ||
          typeof title !== 'string' ||
          typeof body !== 'string' ||
          title.length > 100 ||
          body.length > 240
        )
          return false;
        // Post here rather than through notifyNatively, whose shared notifier
        // treats a refused post as delivered. This port reports the result.
        try {
          const { sendNotification } = await import(
            '@tauri-apps/plugin-notification'
          );
          sendNotification({ title, body });
          return true;
        } catch {
          return false;
        }
      },
    },
  };
}
