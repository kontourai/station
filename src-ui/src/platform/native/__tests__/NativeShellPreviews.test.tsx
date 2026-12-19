/** @vitest-environment jsdom */
import { cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { NativeShellPreviews } from '../NativeShellPreviews';

const host = vi.hoisted(() => ({
  target: 'ios',
  main: true,
  enabled: true,
  failed: false,
  current: true,
  pending: 3,
  query: vi.fn(),
  invoke: vi.fn(),
}));
vi.mock('../../PlatformProfileContext', () => ({
  usePlatformProfile: () => ({
    target: host.target,
    isTauri: host.target !== 'web',
  }),
}));
vi.mock('../tauriInvoke', () => ({ invokeTauri: host.invoke }));
vi.mock('../mainWindow', () => ({ isMainDesktopWindow: () => host.main }));
const authority = { isCurrent: () => host.current };
vi.mock('../../../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => authority,
}));
vi.mock('@kontourai/station-sdk', () => ({
  useFeaturePreviewsQuery: () => ({
    data: [
      {
        id:
          host.target === 'ios'
            ? 'native-attention-badge'
            : 'linux-tray-actions',
        enabled: host.enabled,
      },
    ],
    isError: host.failed,
  }),
  useAttentionQuery: host.query,
}));
beforeEach(() => {
  Object.assign(host, {
    current: true,
    target: 'ios',
    main: true,
    enabled: true,
    failed: false,
    pending: 3,
  });
  host.invoke.mockReset().mockResolvedValue(null);
  host.query.mockReset().mockImplementation(() => ({
    data: { pendingCount: 9, needsYouCount: host.pending, items: [] },
  }));
});
afterEach(cleanup);

test('the iOS badge follows the bell and clears on loss of preview state even with cached data', async () => {
  const view = render(<NativeShellPreviews />);
  await waitFor(() =>
    expect(host.invoke).toHaveBeenCalledWith('station_attention_badge', {
      count: 3,
    }),
  );
  expect(host.query).toHaveBeenCalledWith(authority, { enabled: true });
  host.pending = 1;
  view.rerender(<NativeShellPreviews />);
  await waitFor(() =>
    expect(host.invoke).toHaveBeenLastCalledWith('station_attention_badge', {
      count: 1,
    }),
  );
  host.failed = true;
  view.rerender(<NativeShellPreviews />);
  await waitFor(() =>
    expect(host.invoke).toHaveBeenLastCalledWith('station_attention_badge', {
      count: 0,
    }),
  );
});
test('a Station switch clears the prior badge even when the query retains its data', async () => {
  const view = render(<NativeShellPreviews />);
  await waitFor(() =>
    expect(host.invoke).toHaveBeenLastCalledWith('station_attention_badge', {
      count: 3,
    }),
  );
  host.current = false;
  view.rerender(<NativeShellPreviews />);
  expect(host.query).toHaveBeenLastCalledWith(authority, { enabled: false });
  await waitFor(() =>
    expect(host.invoke).toHaveBeenLastCalledWith('station_attention_badge', {
      count: 0,
    }),
  );
});
test('a disabled badge clears the prior launch without opening an attention feed', async () => {
  host.enabled = false;
  render(<NativeShellPreviews />);
  await waitFor(() =>
    expect(host.invoke).toHaveBeenCalledWith('station_attention_badge', {
      count: 0,
    }),
  );
  expect(host.query).not.toHaveBeenCalled();
});
test('the Linux tray only receives a switch and releases it on unmount', async () => {
  host.target = 'linux';
  const view = render(<NativeShellPreviews />);
  await waitFor(() =>
    expect(host.invoke).toHaveBeenCalledWith('station_linux_tray_actions', {
      enabled: true,
    }),
  );
  view.unmount();
  await waitFor(() =>
    expect(host.invoke).toHaveBeenLastCalledWith('station_linux_tray_actions', {
      enabled: false,
    }),
  );
  expect(host.query).not.toHaveBeenCalled();
});
test.each(['web', 'android', 'windows', 'macos', 'linux'])(
  'no writes from web, unsupported targets or Linux popouts (%s)',
  async (target) => {
    host.target = target;
    host.main = target !== 'linux';
    render(<NativeShellPreviews />);
    await Promise.resolve();
    expect(host.invoke).not.toHaveBeenCalled();
    expect(host.query).not.toHaveBeenCalled();
  },
);
