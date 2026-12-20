import { describe, expect, test } from 'vitest';
import { createNovaVoiceSessionAdapterDependencies } from '../NovaVoiceSessionAdapter';

const credentials = { getCredential: () => undefined };

describe('voice for a Station on the pinned local listener', () => {
  test('opens the listener’s own voice path through the shell and asks no port', async () => {
    const socket = {} as WebSocket;
    const opened: string[] = [];
    const dependencies = createNovaVoiceSessionAdapterDependencies(
      'https://127.0.0.1:4100',
      credentials as never,
      'station-profile:this-computer',
      (url) => {
        opened.push(url);
        return socket;
      },
    );
    expect(await dependencies.fetchVoicePort('https://127.0.0.1:4100')).toBe(0);
    const url = dependencies.deriveVoiceWsUrl(
      'https://127.0.0.1:4100',
      'tauri://localhost/',
      0,
    );
    expect(url).toBe(
      'wss://127.0.0.1:4100/api/voice/socket?agent=station-voice',
    );
    expect(dependencies.createSocket(url)).toBe(socket);
    expect(opened).toEqual([url]);
    // A loopback Station: no credential is presented in an auth frame.
    expect(
      dependencies.isRemoteEndpoint(
        'https://127.0.0.1:4100',
        'tauri://localhost/',
      ),
    ).toBe(false);
  });

  test('every other Station keeps its dedicated voice port', () => {
    const dependencies = createNovaVoiceSessionAdapterDependencies(
      'http://127.0.0.1:3141',
      credentials as never,
      'station-profile:local',
    );
    expect(
      dependencies.deriveVoiceWsUrl(
        'http://127.0.0.1:3141',
        'tauri://localhost/',
        3143,
      ),
    ).toBe('ws://127.0.0.1:3143/?agent=station-voice');
  });
});
