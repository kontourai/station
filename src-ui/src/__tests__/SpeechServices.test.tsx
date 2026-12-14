// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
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
vi.mock('../contexts/VoiceProviderContext', () => ({
  useOptionalVoiceProviderContext: () => null,
}));
afterEach(() => {
  cleanup();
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
      <SpeechServices local={local} scope={scope} />
    </QueryClientProvider>
  );
  const view = render(page(false));
  expect(screen.getByText('Feature previews')).toBeTruthy();
  expect(read).not.toHaveBeenCalled();
  read.mockResolvedValueOnce(tools()).mockResolvedValue(tools(true));
  view.rerender(page(true));
  const button = await screen.findByRole('button', {
    name: 'Download 1.0 MiB on this Station',
  });
  expect(screen.getAllByText('Already on host')).toHaveLength(2);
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
test('a failed status read offers recovery without a speculative download', async () => {
  read.mockRejectedValueOnce(new Error('offline')).mockResolvedValue(tools());
  render(
    <QueryClientProvider client={new QueryClient()}>
      <SpeechServices local scope={scope} />
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
  await screen.findByText('Parakeet · English');
  expect(download).not.toHaveBeenCalled();
});
