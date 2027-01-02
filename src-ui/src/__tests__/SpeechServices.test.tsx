// @vitest-environment jsdom
import { voiceRegistry } from '@kontourai/station-sdk';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { setStreamConnectionState } from '../hooks/orchestration/streamConnectionState';
import { setEvidenceSource } from '../lib/confirmed-writes/station-evidence';
import { SpeechServices } from '../views/providers/SpeechServices';

const read = vi.hoisted(() => vi.fn());
const download = vi.hoisted(() => vi.fn());
vi.mock('@kontourai/station-sdk/client', async (original) => ({
  ...(await original<object>()),
  getMediaToolsStatus: read,
  downloadMediaTools: download,
}));
vi.mock('../contexts/NavigationContext', () => ({
  useNavigation: () => ({ navigate: vi.fn() }),
}));
const connected = vi.hoisted(() => ({
  availableSTT: [],
  availableTTS: [],
  stationName: 'Studio',
  connectSpeech: vi.fn(),
  disconnectSpeech: vi.fn(),
  setSTTProvider: vi.fn(),
  setTTSProvider: vi.fn(),
}));
vi.mock('../contexts/VoiceProviderContext', () => ({
  useVoiceProviderContext: () => connected,
  useOptionalVoiceProviderContext: () => connected,
}));
afterEach(() => {
  cleanup();
  setEvidenceSource(undefined);
  setStreamConnectionState(scope.apiBase, 'unknown');
  connected.connectSpeech.mock.calls[0]?.[0]();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

const scope = { apiBase: 'https://first.test', authorityKey: 'first' };
function tools(installed = false) {
  return {
    components: ['ffmpeg', 'speech-model', 'speech-runtime'].map(
      (component) => ({
        component,
        version: 'v1',
        bytes: 1048576,
        resolution:
          component !== 'speech-model' || installed
            ? {
                status: 'ready',
                origin: component === 'speech-model' ? 'downloaded' : 'host',
                paths: {},
              }
            : { status: 'needs-consent', downloads: [] },
      }),
    ),
  };
}
test('only a deliberate download installs the missing component on the selected Station', async () => {
  const client = new QueryClient();
  const page = (local: boolean) => (
    <QueryClientProvider client={client}>
      <SpeechServices endpoints={false} local={local} scope={scope} />
    </QueryClientProvider>
  );
  const view = render(page(false));
  // A Station that does not serve local speech says where its tools run.
  expect(
    screen.getByText('Speech tools run on a personal Station.'),
  ).toBeTruthy();
  expect(read).not.toHaveBeenCalled();
  read.mockResolvedValueOnce(tools()).mockResolvedValue(tools(true));
  view.rerender(page(true));
  const button = await screen.findByRole('button', {
    name: 'Download 1.0 MiB on Studio',
  });
  const components = within(screen.getByRole('list'));
  expect(components.getAllByRole('listitem')).toHaveLength(3);
  expect(components.getAllByText('Already on host')).toHaveLength(2);
  expect(download).not.toHaveBeenCalled();
  fireEvent.click(button);
  await screen.findByText('Ready for dictation');
  expect(download).toHaveBeenCalledWith(
    scope.apiBase,
    { consent: true, components: ['speech-model'] },
    { requestScope: scope },
  );
  expect(screen.getByText('Installed by Station')).toBeTruthy();
});
test('a lost download answer keeps looking through an outage without starting a second transfer', async () => {
  read
    .mockResolvedValueOnce(tools())
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(tools())
    .mockResolvedValue(tools(true));
  download.mockRejectedValue(new Error('Connection lost'));
  render(
    <QueryClientProvider client={new QueryClient()}>
      <SpeechServices endpoints={false} local scope={scope} />
    </QueryClientProvider>,
  );
  const button = await screen.findByRole<HTMLButtonElement>('button', {
    name: 'Download 1.0 MiB on Studio',
  });
  fireEvent.click(button);
  await screen.findByText('Starting…');
  expect(button.disabled).toBe(true);
  await screen.findByText('Ready for dictation', {}, { timeout: 4000 });
  expect(download).toHaveBeenCalledTimes(1);
  expect(screen.queryByText('Starting…')).toBeNull();
});

test('a restart with the speech model still missing leaves the next download to the person', async () => {
  setStreamConnectionState(scope.apiBase, 'caught-up');
  setEvidenceSource({
    apiBase: scope.apiBase,
    lastBoot: () => ({ id: 'before', at: Date.now() }),
    readBootId: async () => 'after',
  });
  read.mockResolvedValue(tools());
  download.mockRejectedValue(new Error('Connection lost'));
  render(
    <QueryClientProvider client={new QueryClient()}>
      <SpeechServices endpoints={false} local scope={scope} />
    </QueryClientProvider>,
  );
  const button = await screen.findByRole<HTMLButtonElement>('button', {
    name: 'Download 1.0 MiB on Studio',
  });
  fireEvent.click(button);
  await screen.findByText('Not started');
  expect(read.mock.calls.length).toBeGreaterThanOrEqual(3);
  expect(download).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(button.disabled).toBe(false));
});

test('a failed status read offers recovery without a speculative download', async () => {
  read.mockRejectedValueOnce(new Error('offline')).mockResolvedValue(tools());
  render(
    <QueryClientProvider client={new QueryClient()}>
      <SpeechServices endpoints={false} local scope={scope} />
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
  await screen.findByText('Parakeet · English');
  expect(download).not.toHaveBeenCalled();
});

test('browsing a Speaches catalog neither installs nor connects until each separate choice', async () => {
  const model = { id: 'org/voice', task: 'text-to-speech' };
  const server = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ data: [] }))
    .mockResolvedValueOnce(Response.json({ data: [model] }))
    .mockResolvedValueOnce(new Response())
    .mockResolvedValueOnce(Response.json({ data: [model] }));
  vi.stubGlobal('fetch', server);
  render(<SpeechServices endpoints local={false} scope={scope} />);
  fireEvent.click(screen.getByRole('button', { name: 'Set up' }));
  expect(server).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Browse downloads' }));
  const management = await screen.findByLabelText('Manage server models');
  fireEvent.change(management, { target: { value: model.id } });
  expect(server).toHaveBeenCalledTimes(2);
  expect(
    server.mock.calls.every(
      ([, init]) => !init.method || init.method === 'GET',
    ),
  ).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: /Download org/ }));
  const playback = await screen.findByLabelText('Playback model');
  expect(server.mock.calls[2][1].method).toBe('POST');
  expect(connected.connectSpeech).not.toHaveBeenCalled();
  fireEvent.change(playback, { target: { value: model.id } });
  fireEvent.change(screen.getByLabelText('Voice name on the server'), {
    target: { value: 'af_heart' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Use selected models' }));
  expect(connected.setTTSProvider).toHaveBeenCalledWith(
    'speaches-session-output',
  );
  expect(connected.setSTTProvider).not.toHaveBeenCalled();
  expect(voiceRegistry.getTTS('speaches-session-output')?.name).toContain(
    model.id,
  );
  expect(server).toHaveBeenCalledTimes(4);
  connected.connectSpeech.mock.calls[0][0]();
  expect(voiceRegistry.getTTS('speaches-session-output')).toBeUndefined();
  connected.connectSpeech.mockClear();
});
