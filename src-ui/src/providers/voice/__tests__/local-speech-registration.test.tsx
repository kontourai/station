// @vitest-environment jsdom
import { voiceRegistry } from '@kontourai/station-sdk';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { markHomeStartPainted } from '../../../app-shell/after-home-paint';
import {
  useVoiceProviderContext,
  VoiceProviderContext,
} from '../../../contexts/VoiceProviderContext';

const state = vi.hoisted(() => ({
  previews: undefined as { id: string; enabled: boolean }[] | undefined,
  apiBase: 'http://station-a',
  connectionId: 'a',
  verified: true,
  scopes: {} as Record<string, object>,
}));
vi.mock('@kontourai/station-sdk', async (original) => ({
  ...(await original<object>()),
  useFeaturePreviewsQuery: () => ({ data: state.previews }),
}));
vi.mock('../../../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({
    apiBase: state.apiBase,
    connectionId: state.connectionId,
  }),
  // One captured authority per connection, held across renders as the app does.
  useHostRequestAuthorityScope: () => {
    if (!state.verified) return undefined;
    state.scopes[state.connectionId] ??= {
      apiBase: state.apiBase,
      authorityKey: `${state.connectionId}:1`,
      isCurrent: () => true,
    };
    return state.scopes[state.connectionId];
  },
}));
vi.mock('../../../contexts/AuthorityPersistenceContext', () => ({
  useAuthorityPersistence: () => ({
    observation: { environmentId: 'env-a' },
  }),
}));
vi.mock('../../../hooks/useActiveStationName', () => ({
  useActiveStationName: () => 'Studio',
}));
vi.mock('../../../hooks/useServerCapabilities', () => ({
  useServerCapabilities: () => {},
}));
vi.mock('../../../contexts/DeviceSettingsContext', () => ({
  useDeviceSettings: () => ({
    developerToolsEnabled: false,
    // Dictation follows whichever Station this file connects.
    sttProvider: `station-local@${JSON.stringify([state.connectionId, 'env-a'])}`,
  }),
  useDeviceSettingsActions: () => ({ setDeviceSetting: vi.fn() }),
}));
// Browser speech is not under test; its registration would join every list.
vi.mock('../index', () => ({}));
/** The runtime arrives after the first view, in its own chunk. */
async function runtimeReady() {
  await act(async () => {
    markHomeStartPainted();
    await import('../VoiceRuntime');
  });
}
function Probe() {
  const { availableSTT, activeSTT, dictationStatus } =
    useVoiceProviderContext();
  return (
    <>
      <div>
        {availableSTT.map((p) => p.name).join(',')} / {activeSTT?.id}
      </div>
      <output>{dictationStatus}</output>
    </>
  );
}
function tree() {
  return (
    <VoiceProviderContext>
      <Probe />
    </VoiceProviderContext>
  );
}
beforeEach(() => {
  state.previews = undefined;
  state.apiBase = 'http://station-a';
  state.connectionId = 'a';
  state.verified = true;
  state.scopes = {};
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test('disabling the preview while the provider loads prevents registration', async () => {
  const view = render(tree());
  await runtimeReady();
  const registrations: string[] = [];
  const unsubscribe = voiceRegistry.subscribe(() => {
    const provider = voiceRegistry.getSTT('station-local');
    if (provider) registrations.push(provider.id);
  });
  try {
    state.previews = [{ id: 'local-speech', enabled: true }];
    view.rerender(tree());
    state.previews = [{ id: 'local-speech', enabled: false }];
    view.rerender(tree());

    await act(async () => {
      await import('../LocalSpeechSTTProvider');
    });
    expect(registrations).toEqual([]);
  } finally {
    unsubscribe();
  }
});

test('app registration is absent while local-speech is off or unresolved, present while on, and removed on a live disable', async () => {
  const view = render(tree());
  await runtimeReady();
  expect(voiceRegistry.getSTT('station-local')).toBeUndefined();
  state.previews = [
    { id: 'walkthroughs', enabled: true },
    { id: 'local-speech', enabled: false },
  ];
  view.rerender(tree());
  expect(voiceRegistry.getSTT('station-local')).toBeUndefined();
  state.previews = [{ id: 'local-speech', enabled: true }];
  view.rerender(tree());
  expect(await view.findByText('Station (local) / station-local')).toBeTruthy();
  const provider = voiceRegistry.getSTT('station-local');
  expect(provider).toBeDefined();
  state.previews = [{ id: 'local-speech', enabled: false }];
  view.rerender(tree());
  expect(voiceRegistry.getSTT('station-local')).toBeUndefined();
  expect(view.queryByText(/Station \(local\)/)).toBeNull();
});

test('disable and Station switch dispose the old provider including a late microphone permission grant', async () => {
  state.previews = [{ id: 'local-speech', enabled: true }];
  const stop = vi.fn();
  let grant!: (stream: unknown) => void;
  vi.stubGlobal('navigator', {
    mediaDevices: {
      getUserMedia: () =>
        new Promise((resolve) => {
          grant = resolve;
        }),
    },
  });
  vi.stubGlobal('MediaRecorder', class {});
  const view = render(tree());
  await runtimeReady();
  await view.findByText('Station (local) / station-local');
  const old = voiceRegistry.getSTT('station-local')!;
  act(() => old.startListening());
  state.apiBase = 'http://station-b';
  state.connectionId = 'b';
  view.rerender(tree());
  expect(voiceRegistry.getSTT('station-local')).toBeUndefined();
  expect(old.state).toBe('idle');
  grant({ getTracks: () => [{ stop }] });
  await waitFor(() => expect(stop).toHaveBeenCalledOnce());
  await view.findByText('Station (local) / station-local');
  expect(voiceRegistry.getSTT('station-local')).not.toBe(old);
  state.previews = undefined;
  view.rerender(tree());
  expect(voiceRegistry.getSTT('station-local')).toBeUndefined();
});

test('Station speech is registered only while the Station authority is verified', async () => {
  state.previews = [{ id: 'local-speech', enabled: true }];
  state.verified = false;
  const view = render(tree());
  await runtimeReady();
  await act(async () => {
    await import('../LocalSpeechSTTProvider');
  });
  expect(voiceRegistry.getSTT('station-local')).toBeUndefined();
  expect(view.getByText('station-unverified')).toBeTruthy();

  state.verified = true;
  view.rerender(tree());
  expect(await view.findByText('Station (local) / station-local')).toBeTruthy();
  expect(view.getByText('ready')).toBeTruthy();

  state.verified = false;
  view.rerender(tree());
  expect(voiceRegistry.getSTT('station-local')).toBeUndefined();
  expect(view.getByText('station-unverified')).toBeTruthy();
});

test('a missing saved local provider never redirects dictation to a browser service', async () => {
  const release = voiceRegistry.registerSTT({
    id: 'browser',
    name: 'Online speech',
    isSupported: true,
    state: 'idle',
    transcript: '',
    subscribe: () => () => {},
    startListening: vi.fn(),
    stopListening: vi.fn(),
  });
  try {
    state.previews = [{ id: 'local-speech', enabled: true }];
    const view = render(tree());
    await runtimeReady();
    await view.findByText(/Station \(local\) \/ station-local/);
    state.previews = [];
    view.rerender(tree());
    expect(view.getByText('Online speech /')).toBeTruthy();
  } finally {
    release();
  }
});
