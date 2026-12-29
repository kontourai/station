// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

vi.mock('@kontourai/station-connect', () => ({
  useConnections: () => ({ captureCredentialEvidence: () => null }),
}));
vi.mock('../../platform/PlatformProfileContext', () => ({
  usePlatformProfile: () => ({ isTauri: false }),
}));
vi.mock('../OfflineSavedCopies', () => ({ default: () => <p>Copies</p> }));

const reload = vi.fn();
let onLine: ReturnType<typeof vi.spyOn>;

/** The page the web worker answers with while Station cannot be reached. */
async function openOfflinePage() {
  vi.resetModules();
  const { OfflineReadingBoundary } = await import('../OfflineReadingBoundary');
  render(
    <OfflineReadingBoundary>
      <p>Workspace</p>
    </OfflineReadingBoundary>,
  );
  await screen.findByText('Copies');
}
const backOnline = () => {
  onLine.mockReturnValue(true);
  act(() => {
    window.dispatchEvent(new Event('online'));
  });
};

beforeEach(() => {
  document.head.innerHTML = '<meta name="station-offline-shell">';
  onLine = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  reload.mockReset();
  vi.stubGlobal('location', { ...window.location, reload });
});
afterEach(() => {
  cleanup();
  document.head.innerHTML = '';
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test('back online, an offline page nobody has used opens Station by itself', async () => {
  await openOfflinePage();
  backOnline();
  expect(reload).toHaveBeenCalledTimes(1);
});

test('one somebody is reading in says so instead, with the reload', async () => {
  await openOfflinePage();
  screen.getByText('Copies').click();
  backOnline();
  expect(reload).not.toHaveBeenCalled();
  const said = screen.getByRole('status').textContent;
  expect(said).toContain('Online again');
  expect(said).toContain('Reload to go on.');
  expect(screen.getByRole('button', { name: 'Reload' })).toBeTruthy();
});
