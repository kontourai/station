/** @vitest-environment jsdom */
import type { CoreUpdateStatus } from '@kontourai/station-sdk';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { HiddenWarningsPreviewContext } from '../components/notifications/hidden-warnings';
import {
  type UpdateNotice,
  useOpenUpdatesRequest,
  useUpdateNotices,
} from '../components/updates/updatesEvents';
import { AuthorityPersistenceContext } from '../contexts/AuthorityPersistenceContext';
import { HiddenWarnings } from '../views/settings/HiddenWarnings';

let isMobile = false;
let isDesktop = false;
let desktopStatus: Partial<CoreUpdateStatus> | undefined;
const { useCoreUpdateStatusQuery, useConnectedServerUpdateContext } =
  vi.hoisted(() => ({
    useCoreUpdateStatusQuery: vi.fn(),
    useConnectedServerUpdateContext: vi.fn(),
  }));
const context = {
  scopeKey: 'scope:station.test',
  apiBase: 'http://station.test',
  connectionName: 'station',
  reachability: 'connected',
  kind: 'remote-server',
  identity: null,
  identitySettled: true,
  identityReady: true,
  nativeObservationPending: false,
  claimedOwnerUnresolved: false,
  isCurrent: () => true,
};
vi.mock('@kontourai/station-sdk', () => ({
  useCoreUpdateStatusQuery,
}));
vi.mock('../hooks/useConnectedServerUpdateContext', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('../hooks/useConnectedServerUpdateContext')
  >()),
  useConnectedServerUpdateContext,
}));
vi.mock('../platform/PlatformProfileContext', () => ({
  usePlatformProfile: () => ({ isMobile, isDesktop }),
}));
const { CoreUpdateLaunchCheck } = await import(
  '../components/CoreUpdateLaunchCheck'
);

let notices: readonly UpdateNotice[] = [];
let openRequest: ReturnType<typeof useOpenUpdatesRequest>;
function UpdatesObserver() {
  notices = useUpdateNotices();
  openRequest = useOpenUpdatesRequest();
  return null;
}
function renderCheck(
  props: React.ComponentProps<typeof CoreUpdateLaunchCheck> = {},
) {
  return render(
    <>
      <CoreUpdateLaunchCheck apiBase="http://station.test" {...props} />
      <UpdatesObserver />
    </>,
  );
}
function HideUpdateNotice({
  target = 'server',
}: {
  target?: 'server' | 'desktop';
}) {
  const notice = useUpdateNotices().find((notice) => notice.target === target);
  return notice ? (
    <button type="button" onClick={notice.onHide}>
      Hide until it changes
    </button>
  ) : null;
}

test('hides a server update until a different target is offered', async () => {
  desktopStatus = {
    currentVersion: '1.0.0',
    latestVersion: '2.0.0',
    releaseCheck: 'verified',
    updateAvailable: true,
  };
  const ui = () => (
    <HiddenWarningsPreviewContext.Provider value={true}>
      <AuthorityPersistenceContext.Provider
        value={{
          status: 'verified',
          namespace: 'update-warning-test',
          observation: null,
        }}
      >
        <CoreUpdateLaunchCheck apiBase="http://station.test" />
        <HideUpdateNotice />
        <HiddenWarnings />
      </AuthorityPersistenceContext.Provider>
    </HiddenWarningsPreviewContext.Provider>
  );
  const view = render(ui());
  const hide = { name: 'Hide until it changes' };
  fireEvent.click(await screen.findByRole('button', hide));
  expect(screen.queryByRole('button', hide)).toBeNull();
  const listed = { name: 'Show again: Server update available' };
  expect(screen.getByRole('button', listed)).toBeTruthy();
  desktopStatus = { ...desktopStatus, latestVersion: '3.0.0' };
  view.rerender(ui());
  expect(await screen.findByRole('button', hide)).toBeTruthy();
  expect(screen.queryByRole('button', listed)).toBeNull();
});

const feedProps = {
  feedUrl: 'https://updates.example.test/feed',
  providerOrigin: 'https://updates.example.test',
  installedVersion: '1.0.0',
};
function feedResponse(
  version = '2.0.0',
  releaseUrl = 'https://updates.example.test/app',
) {
  return {
    ok: true,
    url: feedProps.feedUrl,
    json: async () => ({ channel: 'stable', version, releaseUrl }),
  } as Response;
}
test('hides a mobile update until the release version changes', async () => {
  isMobile = true;
  let version = '2.0.0';
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
    feedResponse(version),
  );
  const ui = (feedId: number) => (
    <HiddenWarningsPreviewContext.Provider value={true}>
      <AuthorityPersistenceContext.Provider
        value={{
          status: 'verified',
          namespace: 'mobile-update-warning-test',
          observation: null,
        }}
      >
        <CoreUpdateLaunchCheck
          key={feedId}
          apiBase="http://station.test"
          {...feedProps}
        />
        <HideUpdateNotice target="desktop" />
        <HiddenWarnings />
      </AuthorityPersistenceContext.Provider>
    </HiddenWarningsPreviewContext.Provider>
  );
  const view = render(ui(1));
  const hide = { name: 'Hide until it changes' };
  fireEvent.click(await screen.findByRole('button', hide));
  const listed = { name: 'Show again: App update available' };
  expect(screen.queryByRole('button', hide)).toBeNull();
  expect(screen.getByRole('button', listed)).toBeTruthy();

  version = '3.0.0';
  view.rerender(ui(2));
  expect(await screen.findByRole('button', hide)).toBeTruthy();
  expect(screen.queryByRole('button', listed)).toBeNull();
});

function expectQueryEnabled(enabled: boolean) {
  expect(useCoreUpdateStatusQuery).toHaveBeenLastCalledWith(
    'http://station.test',
    expect.objectContaining({ enabled }),
    expect.objectContaining({
      scopeKey: 'scope:station.test\u0000no-boot',
      assertCurrent: context.isCurrent,
    }),
  );
}

beforeEach(() => {
  isMobile = false;
  isDesktop = false;
  desktopStatus = undefined;
  notices = [];
  useCoreUpdateStatusQuery.mockReset();
  useCoreUpdateStatusQuery.mockImplementation(() => ({ data: desktopStatus }));
  useConnectedServerUpdateContext.mockReset();
  useConnectedServerUpdateContext.mockReturnValue(context);
});
afterEach(() => vi.restoreAllMocks());

describe('CoreUpdateLaunchCheck notices', () => {
  test.each([true, false])(
    'verified archive attention requires both release versions (complete=%s)',
    (complete) => {
      desktopStatus = {
        installKind: 'archive-service',
        applyMethod: 'service-update',
        releaseCheck: 'verified',
        updateAvailable: true,
        currentVersion: '0.8.0-preview.1',
        latestVersion: complete ? '0.8.0-preview.2' : undefined,
      };
      renderCheck();
      expect(notices).toEqual(
        complete
          ? [
              expect.objectContaining({
                target: 'server',
                updateAvailable: true,
                summaryOnly: true,
              }),
            ]
          : [],
      );
    },
  );

  test.each([1, 3])(
    'publishes a source comparison of %i commits as a summary-only notice',
    (behind) => {
      desktopStatus = {
        updateAvailable: true,
        installKind: 'source-checkout',
        applyMethod: 'git-pull',
        behind,
        ahead: 0,
      };
      const { container } = renderCheck();
      expect(container.firstChild).toBeNull();
      expect(notices).toEqual([
        expect.objectContaining({
          target: 'server',
          message: `Server checkout is ${behind} commit${behind === 1 ? '' : 's'} behind its configured upstream.`,
          // The server section states the same comparison: the notice
          // only drives the Updates control status, with no action.
          summaryOnly: true,
          updateAvailable: true,
        }),
      ]);
      expect(notices[0]?.onAction).toBeUndefined();
      // Publishing never opens Updates by itself.
      expect(openRequest.pending).toBe(false);
      expectQueryEnabled(true);
    },
  );

  test.each([
    { installKind: 'desktop-bundle' as const, behind: undefined, ahead: 0 },
    { installKind: 'desktop-bundle' as const, behind: 3, ahead: 0 },
    { installKind: 'source-checkout' as const, behind: 3, ahead: 2 },
    { installKind: 'source-checkout' as const, behind: 0, ahead: 0 },
  ])(
    'does not turn stamp differences or a diverged/current checkout into an offer: %j',
    (facts) => {
      desktopStatus = {
        updateAvailable: true,
        applyMethod: 'reinstall',
        currentHash: 'aaaaaaa',
        remoteHash: 'bbbbbbb',
        ...facts,
      };
      renderCheck();
      expect(notices).toEqual([]);
    },
  );

  test.each([
    ['embedded sidecar', { kind: 'embedded-sidecar' }],
    ['failed identity', { identityReady: false }],
    ['pending identity', { identityReady: false, identitySettled: false }],
    ['pending native observation', { nativeObservationPending: true }],
    ['unresolved claimed owner', { claimedOwnerUnresolved: true }],
  ])('withholds the desktop source query for %s', (_label, change) => {
    isDesktop = true;
    useConnectedServerUpdateContext.mockReturnValue({ ...context, ...change });
    renderCheck();
    expect(useConnectedServerUpdateContext).toHaveBeenCalledWith({
      identityEnabled: true,
    });
    expectQueryEnabled(false);
    expect(notices).toEqual([]);
  });

  test.each([true, false])(
    'leaves native identity correlation off when mobile=%s',
    (mobile) => {
      isMobile = mobile;
      renderCheck();
      expect(useConnectedServerUpdateContext).toHaveBeenCalledWith({
        identityEnabled: false,
      });
      expectQueryEnabled(!mobile);
    },
  );

  test('a current selected Station publishes no update notice', () => {
    desktopStatus = { updateAvailable: false };
    renderCheck();
    expect(notices).toEqual([]);
  });

  test('a mobile build without an update channel neither probes nor reports failure', () => {
    isMobile = true;
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    renderCheck({ feedUrl: '', providerOrigin: '' });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(notices).toEqual([]);
  });

  test('retiring a mobile check before its module loads prevents the request', async () => {
    isMobile = true;
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(feedResponse());
    const view = renderCheck(feedProps);
    view.unmount();
    await vi.dynamicImportSettled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test('rejects a different feed origin before sending a request', async () => {
    isMobile = true;
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(feedResponse());
    renderCheck({ ...feedProps, feedUrl: 'https://other.example.test/feed' });
    await waitFor(() =>
      expect(notices[0]?.detail).toBe(
        'Native app update feed has untrusted provenance.',
      ),
    );
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test('publishes a real check failure and retries through its notice action', async () => {
    isMobile = true;
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(feedResponse());
    renderCheck(feedProps);
    await waitFor(() =>
      expect(notices).toEqual([
        expect.objectContaining({
          target: 'desktop',
          detail: 'Try again in a moment.',
          actionLabel: 'Retry update check',
        }),
      ]),
    );
    act(() => notices[0].onAction?.());
    await waitFor(() =>
      expect(notices).toEqual([
        expect.objectContaining({
          message: 'Station 2.0.0 is available.',
          href: 'https://updates.example.test/app',
        }),
      ]),
    );
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  test('reads the provenance-pinned app feed rather than the selected Station', async () => {
    isMobile = true;
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(feedResponse());
    renderCheck({ ...feedProps, apiBase: 'https://selected-station.test' });
    await waitFor(() => expect(notices).toHaveLength(1));
    expect(String(fetchSpy.mock.calls[0][0])).toBe(feedProps.feedUrl);
    expect(fetchSpy.mock.calls[0][1]).toEqual(
      expect.objectContaining({ redirect: 'error' }),
    );
  });

  test.each([
    [
      'insecure release',
      'https://updates.example.test/feed',
      'http://downloads.example/app.apk',
    ],
    [
      'cross-origin response',
      'https://cdn.example.test/feed',
      'https://updates.example.test/app',
    ],
  ])(
    'rejects %s without publishing an install action',
    async (_label, url, releaseUrl) => {
      isMobile = true;
      vi.spyOn(globalThis, 'fetch').mockResolvedValue({
        ...feedResponse('2.0.0', releaseUrl),
        url,
      });
      renderCheck(feedProps);
      await waitFor(() =>
        expect(notices[0]?.detail).toBe('Try again in a moment.'),
      );
      expect(notices.some((notice) => notice.href)).toBe(false);
    },
  );

  test.each([
    ['1.2.3', '1.2.3', false],
    ['1.2.3', '1.2.4', true],
    ['1.2.3', '1.2.2', false],
    ['1.2.3-preview.2', '1.2.3-preview.10', true],
    ['1.2.3-preview.10', '1.2.3', true],
    ['1.2.3', '1.2.4-preview.1', true],
    ['1.2.3', '1.2.3-preview.1', false],
  ])(
    'orders installed %s against feed %s',
    async (installedVersion, version, available) => {
      isMobile = true;
      let answerFeed!: (value: unknown) => void;
      vi.spyOn(globalThis, 'fetch').mockResolvedValue({
        ...feedResponse(),
        json: () =>
          new Promise((resolve) => {
            answerFeed = resolve;
          }),
      });
      renderCheck({ ...feedProps, installedVersion });
      await waitFor(() => expect(answerFeed).toBeDefined());
      await act(async () =>
        answerFeed({
          channel: 'stable',
          version,
          releaseUrl: 'https://updates.example.test/app',
        }),
      );
      expect(
        notices.some(
          (notice) => notice.href === 'https://updates.example.test/app',
        ),
      ).toBe(available);
      expect(notices.some((notice) => notice.detail)).toBe(false);
    },
  );

  test('publishes an outbound release URL without opening a window or installing automatically', async () => {
    isMobile = true;
    const openSpy = vi.spyOn(window, 'open');
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(feedResponse());
    renderCheck(feedProps);
    await waitFor(() =>
      expect(notices[0]?.href).toBe('https://updates.example.test/app'),
    );
    expect(notices[0]?.onAction).toBeUndefined();
    expect(openSpy).not.toHaveBeenCalled();
  });

  test.each([false, true])(
    'does not probe the app feed in desktop=%s shells',
    (desktop) => {
      isDesktop = desktop;
      const fetchSpy = vi.spyOn(globalThis, 'fetch');
      renderCheck(feedProps);
      expect(fetchSpy).not.toHaveBeenCalled();
    },
  );
});
