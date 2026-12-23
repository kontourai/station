// @vitest-environment jsdom
/**
 * The microphone and transcription tests in Voice settings, through the real
 * voice context, device settings store, recorder provider and SDK upload.
 * Only the device (microphone, recorder, analyser) and the network are
 * doubles, so each test can say what left this device and who received it.
 */
import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { markHomeStartPainted } from '../app-shell/after-home-paint';
import { VoiceDiagnostics } from '../components/voice/VoiceDiagnostics';
import { AuthorityPersistenceContext } from '../contexts/AuthorityPersistenceContext';
import { VoiceProviderContext } from '../contexts/VoiceProviderContext';
import { useSTT } from '../hooks/useSTT';
import { deviceSettingsStore } from '../lib/device-settings-store';
import { SPEECH_OFF, stationIdentity } from '../providers/voice/speechChoice';
import { claimAudio, releaseAudio } from '../providers/voice/voicePlayback';

const at = vi.hoisted(() => ({ id: 'a', scope: undefined as unknown }));

vi.mock('@kontourai/station-sdk', async (original) => ({
  ...(await original<object>()),
  useFeaturePreviewsQuery: () => ({
    data: [{ id: 'local-speech', enabled: true }],
  }),
}));
vi.mock('../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({
    apiBase: `http://station-${at.id}`,
    connectionId: at.id,
  }),
  useHostRequestAuthorityScope: () => at.scope,
}));
vi.mock('../hooks/useServerCapabilities', () => ({
  useServerCapabilities: () => {},
}));
vi.mock('../hooks/useActiveStationName', () => ({
  useActiveStationName: () => `Studio ${at.id.toUpperCase()}`,
}));

class Recorder {
  static isTypeSupported = () => true;
  state = 'inactive';
  mimeType = 'audio/webm';
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  start() {
    this.state = 'recording';
  }
  stop() {
    this.state = 'inactive';
    this.ondataavailable?.({ data: new Blob(['audio']) });
    this.onstop?.();
  }
}
let level = 0.2;
const measured = vi.fn();
/** The analyser has read the open microphone at least once. */
const measuredSound = () => waitFor(() => expect(measured).toHaveBeenCalled());
class Context {
  state = 'running';
  createMediaStreamSource = () => ({ connect() {}, disconnect() {} });
  createAnalyser = () => ({
    fftSize: 0,
    getFloatTimeDomainData: (samples: Float32Array) => {
      samples.fill(level);
      measured();
    },
  });
  close = async () => {};
}

const stopTrack = vi.fn();
const microphone = vi.fn();
const network = vi.fn();
const createUrl = vi.fn(() => 'blob:clip');
const revokeUrl = vi.fn();
let toolsReady: boolean;
let transcribe: () => Promise<Response>;

const transcribed = (...texts: string[]) =>
  Response.json({
    success: true,
    data: {
      status: 'transcribed',
      engine: { runtime: 'r', model: 'm' },
      durationMs: 1,
      segments: texts.map((text) => ({
        startMs: 0,
        endMs: 1,
        text,
        tokens: [],
      })),
    },
  });
const uploads = () =>
  network.mock.calls.filter(([url]) =>
    String(url).endsWith('/api/transcription'),
  );

function connect(id: string) {
  at.id = id;
  at.scope = {
    apiBase: `http://station-${id}`,
    authorityKey: id,
    isCurrent: () => at.id === id,
  };
}
const boundTo = (id: string) =>
  `station-local@${stationIdentity(id, `env-${id}`)}`;

/** A composer elsewhere on the page, sharing the one provider. */
function Composer() {
  const stt = useSTT();
  return (
    <div data-testid="composer" data-state={stt.state}>
      {stt.transcript}
      <button type="button" onClick={() => stt.startListening()}>
        Dictate elsewhere
      </button>
    </div>
  );
}

function open() {
  const client = new QueryClient();
  const tree = () => (
    <QueryClientProvider client={client}>
      <AuthorityPersistenceContext.Provider
        value={{
          status: 'verified',
          namespace: at.id,
          observation: { environmentId: `env-${at.id}` } as never,
        }}
      >
        <VoiceProviderContext>
          <VoiceDiagnostics />
          <Composer />
        </VoiceProviderContext>
      </AuthorityPersistenceContext.Provider>
    </QueryClientProvider>
  );
  const view = render(tree());
  return { ...view, update: () => view.rerender(tree()) };
}
const button = (name: string) =>
  screen.findByRole<HTMLButtonElement>('button', { name });
/** Looked up each time: a new service or Station replaces the control. */
const enabled = (name: string) =>
  waitFor(() => {
    const target = screen.getByRole<HTMLButtonElement>('button', { name });
    expect(target.disabled).toBe(false);
    return target;
  });
async function press(name: string) {
  fireEvent.click(await enabled(name));
}
async function hidePage() {
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
  await act(async () => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
}

beforeEach(() => {
  // jsdom's document opens at `/`; Settings does not wait for Home.
  markHomeStartPainted();
  localStorage.clear();
  deviceSettingsStore.reloadFromStorage();
  connect('a');
  deviceSettingsStore.set('sttProvider', boundTo('a'));
  level = 0.2;
  toolsReady = true;
  transcribe = async () => transcribed('hello', 'uh there');
  stopTrack.mockReset();
  measured.mockReset();
  createUrl.mockClear();
  revokeUrl.mockClear();
  microphone.mockReset().mockImplementation(async () => ({
    getTracks: () => [{ stop: stopTrack }],
  }));
  network.mockReset().mockImplementation(async (url: string) => {
    if (url.endsWith('/api/transcription')) return transcribe();
    if (url.endsWith('/api/media-tools/status'))
      return Response.json({
        success: true,
        data: {
          components: ['ffmpeg', 'speech-model', 'speech-runtime'].map(
            (component) => ({
              component,
              version: 'v1',
              bytes: 1,
              resolution: toolsReady
                ? { status: 'ready', origin: 'host', paths: {} }
                : { status: 'needs-consent', downloads: [] },
            }),
          ),
        },
      });
    throw new Error(`Unexpected request ${url}`);
  });
  vi.stubGlobal('fetch', network);
  vi.stubGlobal('MediaRecorder', Recorder);
  vi.stubGlobal('AudioContext', Context);
  vi.stubGlobal('isSecureContext', true);
  Object.assign(URL, {
    createObjectURL: createUrl,
    revokeObjectURL: revokeUrl,
  });
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia: microphone },
  });
  setClientCredentialResolver(() => ({
    credential: 'test',
    origin: `http://station-${at.id}`,
    requestAuthority: at.scope as never,
  }));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  setClientCredentialResolver(undefined);
  vi.unstubAllGlobals();
});

test('the microphone test plays back here and makes no request', async () => {
  const view = open();
  await enabled('Test transcription');
  expect(microphone).not.toHaveBeenCalled();
  network.mockClear();
  await press('Test microphone');
  await screen.findByText(/Say something/);
  await measuredSound();
  await press('Stop test');
  await screen.findByText('Your microphone works.');
  expect(screen.getByLabelText('Your microphone test')).toHaveProperty(
    'src',
    'blob:clip',
  );
  expect(stopTrack).toHaveBeenCalled();
  expect(network).not.toHaveBeenCalled();
  view.unmount();
  expect(revokeUrl).toHaveBeenCalledWith('blob:clip');
});

test('silence and a refused microphone are told apart, and a retry recovers', async () => {
  level = 0;
  open();
  await press('Test microphone');
  await screen.findByText(/Say something/);
  await measuredSound();
  await press('Stop test');
  await screen.findByText(/No sound reached the microphone/);

  microphone.mockRejectedValueOnce(new DOMException('no', 'NotAllowedError'));
  await press('Test microphone');
  await screen.findByText(/permission was denied/);
  await press('Test microphone');
  await screen.findByText(/Say something/);
  expect(screen.queryByText(/permission was denied/)).toBeNull();
});

test('the microphone test ends by itself after ten seconds', async () => {
  open();
  const target = await enabled('Test microphone');
  vi.useFakeTimers();
  fireEvent.click(target);
  await act(async () => vi.advanceTimersByTimeAsync(9_900));
  expect(stopTrack).not.toHaveBeenCalled();
  await act(async () => vi.advanceTimersByTimeAsync(200));
  expect(stopTrack).toHaveBeenCalled();
  expect(screen.getByText('Your microphone works.')).toBeTruthy();
});

test('a permission granted after the page was left opens nothing', async () => {
  let grant = (_: unknown) => {};
  microphone.mockImplementation(
    () =>
      new Promise((resolve) => {
        grant = resolve;
      }),
  );
  const view = open();
  await press('Test microphone');
  view.unmount();
  await act(async () => grant({ getTracks: () => [{ stop: stopTrack }] }));
  expect(stopTrack).toHaveBeenCalled();
  expect(createUrl).not.toHaveBeenCalled();
});

test('a sample names its Station first and shows its words only here', async () => {
  open();
  await screen.findByText(/Recordings go to Studio A/);
  expect(microphone).not.toHaveBeenCalled();
  await press('Test transcription');
  await press('Stop and transcribe');
  await screen.findByText('hello uh there');
  expect(uploads().map(([url]) => url)).toEqual([
    'http://station-a/api/transcription',
  ]);
  const composer = screen.getByTestId('composer');
  expect(composer.dataset.state).toBe('idle');
  expect(composer.textContent).toBe('Dictate elsewhere');
});

test('a sample stops and is transcribed after fifteen seconds', async () => {
  open();
  const target = await enabled('Test transcription');
  vi.useFakeTimers();
  fireEvent.click(target);
  await act(async () => vi.advanceTimersByTimeAsync(14_000));
  expect(uploads()).toHaveLength(0);
  await act(async () => vi.advanceTimersByTimeAsync(1_500));
  expect(uploads()).toHaveLength(1);
});

test('no speech and a refusal each say what to do', async () => {
  transcribe = async () => transcribed();
  open();
  await press('Test transcription');
  await press('Stop and transcribe');
  await screen.findByText(/No speech was detected/);

  transcribe = async () =>
    Response.json({ success: false, error: 'no' }, { status: 403 });
  await press('Test transcription');
  await press('Stop and transcribe');
  await screen.findByText(/refused local transcription/);
  expect(screen.queryByText(/No speech was detected/)).toBeNull();
});

test('missing speech tools are explained without opening the microphone', async () => {
  toolsReady = false;
  open();
  await press('Test transcription');
  await screen.findByText(/Finish setup above/);
  expect(microphone).not.toHaveBeenCalled();
});

test('cancelling an upload shows no result', async () => {
  let answer = (_: Response) => {};
  transcribe = () =>
    new Promise((resolve) => {
      answer = resolve;
    });
  open();
  await press('Test transcription');
  await press('Stop and transcribe');
  await press('Cancel test');
  await act(async () => answer(transcribed('too late')));
  await button('Test transcription');
  expect(screen.queryByText('too late')).toBeNull();
  expect(screen.queryByText(/No speech/)).toBeNull();
});

test('hiding the page, changing the choice or the Station uploads nothing', async () => {
  const view = open();
  await press('Test transcription');
  await button('Stop and transcribe');
  await hidePage();
  await button('Test transcription');
  expect(stopTrack).toHaveBeenCalled();

  stopTrack.mockClear();
  await press('Test transcription');
  await button('Stop and transcribe');
  act(() => deviceSettingsStore.set('sttProvider', SPEECH_OFF));
  expect(stopTrack).toHaveBeenCalled();

  act(() => deviceSettingsStore.set('sttProvider', boundTo('a')));
  stopTrack.mockClear();
  await press('Test transcription');
  await button('Stop and transcribe');
  connect('b');
  view.update();
  await waitFor(() => expect(stopTrack).toHaveBeenCalled());
  expect(uploads()).toHaveLength(0);
});

test('hiding the page ends the microphone test', async () => {
  open();
  await press('Test microphone');
  await screen.findByText(/Say something/);
  await hidePage();
  await button('Test microphone');
  expect(stopTrack).toHaveBeenCalled();
  expect(createUrl).not.toHaveBeenCalled();
});

test('a test never overlaps a call, a dictation or the other test', async () => {
  open();
  await enabled('Test transcription');
  const call = Symbol('call');
  act(() => {
    claimAudio(call);
  });
  expect((await button('Test microphone')).disabled).toBe(true);
  expect((await button('Test transcription')).disabled).toBe(true);
  act(() => releaseAudio(call));

  await press('Dictate elsewhere');
  await waitFor(() => expect(microphone).toHaveBeenCalledTimes(1));
  await press('Test microphone');
  await screen.findByText(/Finish the active call, dictation or test first/);
  expect((await button('Test transcription')).disabled).toBe(true);
  expect(microphone).toHaveBeenCalledTimes(1);
  cleanup();

  open();
  await press('Test microphone');
  await screen.findByText(/Say something/);
  expect((await button('Test transcription')).disabled).toBe(true);
  fireEvent.click(await button('Dictate elsewhere'));
  expect(microphone).toHaveBeenCalledTimes(2);
  await press('Stop test');
  await enabled('Test transcription');
});

test('the microphone test waits for the services, so their arrival cannot end it', async () => {
  open();
  await waitFor(() => {
    const target = screen.getByRole<HTMLButtonElement>('button', {
      name: /Test microphone|Stop test/,
    });
    if (target.textContent === 'Test microphone') fireEvent.click(target);
    expect(microphone).toHaveBeenCalled();
  });
  await enabled('Stop test');
  await measuredSound();
  expect(stopTrack).not.toHaveBeenCalled();
  expect(microphone).toHaveBeenCalledTimes(1);
});
