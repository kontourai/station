/**
 * @vitest-environment jsdom
 */

import type {
  ServerUpdateRunningTurns,
  ServerUpdateState,
  ServiceUpdateProgress,
} from '@kontourai/station-contracts/system-status';
import type {
  CoreUpdateRestartExpectation,
  CoreUpdateRestartStatus,
  CoreUpdateStatus,
} from '@kontourai/station-sdk';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { ConnectedServerUpdateContext } from '../hooks/useConnectedServerUpdateContext';

const { requestCoreUpdateRestartStatus } = vi.hoisted(() => ({
  requestCoreUpdateRestartStatus: vi.fn(),
}));

const queryState: {
  data: CoreUpdateStatus | undefined;
  isFetching: boolean;
  error: Error | null;
  refetch: () => void;
  dataUpdatedAt: number;
} = {
  data: undefined,
  isFetching: false,
  error: null,
  refetch: vi.fn(),
  dataUpdatedAt: 1_786_000_000_000,
};

let applyOptions:
  | {
      onSuccess?: (data: {
        success: boolean;
        updating?: boolean;
        restarting?: boolean;
        restart?: CoreUpdateRestartExpectation;
        serviceUpdate?: { requestId: string };
      }) => void;
    }
  | undefined;
/** The service-update progress poll (#2675 D3): its data and its options. */
const serviceProgressState: {
  data: ServiceUpdateProgress | undefined;
  isError: boolean;
} = { data: undefined, isError: false };
let serviceProgressOptions:
  | {
      enabled: boolean;
      refetchInterval: (
        progress: ServiceUpdateProgress | undefined,
      ) => number | false;
    }
  | undefined;
const applyReset = vi.fn();
const applyMutate = vi.fn();
/** #3851: the pushed server update state, the action mutation and the turns. */
const serverUpdateQuery: { data: ServerUpdateState | undefined } = {
  data: undefined,
};
const serverUpdateActions: unknown[] = [];
const runningTurnsQuery: {
  data: ServerUpdateRunningTurns | undefined;
  isPending: boolean;
  isError: boolean;
  isSuccess: boolean;
} = { data: undefined, isPending: false, isError: false, isSuccess: false };

vi.mock('@kontourai/station-sdk', () => ({
  useCoreUpdateStatusQuery: () => queryState,
  useServerUpdateStateQuery: () => ({ ...serverUpdateQuery, refetch: vi.fn() }),
  useServerUpdateRunningTurnsQuery: () => runningTurnsQuery,
  useServerUpdateActionMutation: () => ({
    mutate: (
      request: unknown,
      options?: { onSuccess?: (data: { requestId: string | null }) => void },
    ) => {
      serverUpdateActions.push(request);
      options?.onSuccess?.({ requestId: 'r-applied' });
    },
    isPending: false,
    error: null,
  }),
  useServiceUpdateProgressQuery: (
    _apiBase: string,
    options: typeof serviceProgressOptions,
  ) => {
    serviceProgressOptions = options;
    return serviceProgressState;
  },
  useApplyCoreUpdateMutation: (
    _apiBase: string,
    options: typeof applyOptions,
  ) => {
    applyOptions = options;
    return {
      mutate: applyMutate,
      reset: applyReset,
      isPending: false,
      error: null,
    };
  },
}));

vi.mock('@kontourai/station-sdk/core-update-restart-status', () => ({
  requestCoreUpdateRestartStatus,
}));

const { CoreUpdateCheck } = await import('../views/settings/CoreUpdateCheck');

/** The header's status badge, empty when the card claims no status. */
function badgeText(): string {
  return document.querySelector('header [role="status"]')?.textContent ?? '';
}

/** The header's version line, as text ("current → to target"). */
function versionLine(): string | null {
  return (
    document
      .querySelector('header code')
      ?.closest('p')
      ?.textContent?.replace(/\s+/g, ' ')
      .trim() ?? null
  );
}

/** The card's primary actions, by label: at most one at a time. */
function primaryActions(): string[] {
  return Array.from(
    document.querySelectorAll('.server-update .button--primary'),
    (button) => button.textContent ?? '',
  );
}

/** Whether a node sits inside the card's folded Details. */
function inDetails(node: Element): boolean {
  return node.closest('details.server-update__details') !== null;
}

const STARTED_AT = new Date('2026-08-09T12:00:00.000Z');
const VIEW_IDENTITY = {
  instanceId: 'view-instance',
  bootId: '11111111-1111-4111-8111-111111111111',
  sha: 'a'.repeat(40),
};
const ANSWER_IDENTITY = {
  ...VIEW_IDENTITY,
  shaSource: 'build-stamp' as const,
};

function makeContext(
  overrides: Partial<ConnectedServerUpdateContext> = {},
): ConnectedServerUpdateContext {
  return {
    scopeKey: 'scope-a',
    apiBase: 'http://localhost:3141',
    connectionName: 'station',
    reachability: 'connected',
    kind: 'remote-server',
    identity: VIEW_IDENTITY,
    identitySettled: true,
    identityReady: true,
    nativeObservationPending: false,
    claimedOwnerUnresolved: false,
    isCurrent: () => true,
    ...overrides,
  };
}

function expectedRestart(
  overrides: Partial<CoreUpdateRestartExpectation> = {},
): CoreUpdateRestartExpectation {
  return {
    expectedHash: 'bbbbbbb',
    expectedInstanceId: 'instance-1',
    deadlineAt: new Date(STARTED_AT.getTime() + 95_000).toISOString(),
    ...overrides,
  };
}

function restartStatus(
  status: 'pending' | 'verified' | 'failed',
  expected = expectedRestart(),
): CoreUpdateRestartStatus {
  return status === 'pending'
    ? { status, ...expected }
    : {
        status,
        ...expected,
        resolvedAt: new Date(STARTED_AT.getTime() + 1_000).toISOString(),
      };
}

function renderWith(
  status: CoreUpdateStatus,
  context: ConnectedServerUpdateContext | null = makeContext(),
) {
  queryState.data = status;
  queryState.error = null;
  return render(
    <CoreUpdateCheck apiBase="http://localhost:3141" context={context} />,
  );
}

/** A behind source checkout whose answering identity matches the view. */
function behindCheckout(
  overrides: Partial<CoreUpdateStatus> = {},
): CoreUpdateStatus {
  return {
    installKind: 'source-checkout',
    applyMethod: 'git-pull',
    branch: 'main',
    currentHash: 'aaaaaaa',
    remoteHash: 'bbbbbbb',
    behind: 2,
    ahead: 0,
    updateAvailable: true,
    serverIdentity: ANSWER_IDENTITY,
    provenanceIssue: null,
    technicalDetail: null,
    selfUpdateUnavailableReason: null,
    ...overrides,
  };
}

afterEach(() => {
  vi.useRealTimers();
  requestCoreUpdateRestartStatus.mockReset();
  vi.mocked(queryState.refetch).mockReset();
  applyOptions = undefined;
  queryState.isFetching = false;
  serviceProgressState.data = undefined;
  serviceProgressState.isError = false;
  serviceProgressOptions = undefined;
  applyReset.mockReset();
  applyMutate.mockReset();
  runningTurnsQuery.data = undefined;
  runningTurnsQuery.isSuccess = false;
  queryState.dataUpdatedAt = 1_786_000_000_000;
});

describe('CoreUpdateCheck affordances by applyMethod (AC5)', () => {
  test('a source update names affected turns and waits for explicit confirmation before applying', () => {
    runningTurnsQuery.data = { turns: [], hiddenCount: 2 };
    runningTurnsQuery.isSuccess = true;
    renderWith(behindCheckout());
    fireEvent.click(
      screen.getByRole('button', { name: 'Update server checkout' }),
    );
    expect(applyMutate).not.toHaveBeenCalled();
    expect(screen.getByText('2 turns you cannot see')).toBeTruthy();
    expect(screen.getByText(/disconnects every client/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Later' }));
    expect(applyMutate).not.toHaveBeenCalled();
    fireEvent.click(
      screen.getByRole('button', { name: 'Update server checkout' }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Update and restart' }));
    expect(applyMutate).toHaveBeenCalledTimes(1);
  });
  test('changing the selected server invalidates an open source-update confirmation', () => {
    const mounted = renderWith(behindCheckout());
    fireEvent.click(
      screen.getByRole('button', { name: 'Update server checkout' }),
    );
    expect(screen.getByRole('alertdialog')).toBeTruthy();
    mounted.rerender(
      <CoreUpdateCheck
        apiBase="http://localhost:3141"
        context={makeContext({ scopeKey: 'scope-b' })}
      />,
    );
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(applyMutate).not.toHaveBeenCalled();
  });
  test('a reinstall bundle with a differing stamp shows the S10 source-ref facts, never an apply button or release claim', () => {
    renderWith({
      installKind: 'desktop-bundle',
      applyMethod: 'reinstall',
      channel: 'nightly',
      branch: 'main',
      currentHash: 'aaaaaaa',
      remoteHash: 'bbbbbbb',
      updateAvailable: true,
    });
    expect(
      screen.queryByRole('button', { name: 'Update server checkout' }),
    ).toBeNull();
    // S10, verbatim: SHA inequality is a build-stamp fact, never a release.
    const differsLine = screen.getByText(
      'This build differs from the configured source ref. This check does not establish whether an installable release is available.',
    );
    // The differs state must NOT speak in the success voice — no success
    // tone class, no success glyph (verifier injection: tone/glyph flipped).
    expect(differsLine.className).toContain('settings__update-msg--warning');
    expect(differsLine.className).not.toContain(
      'settings__update-msg--success',
    );
    expect(differsLine.className).not.toContain(
      'settings__update-text--success',
    );
    expect(differsLine.querySelector('svg')).toBeNull();
    // #2144 slice 6 item C: the channel now states where it came from.
    expect(
      screen.getByText(/Update channel: nightly \(set at install\)/),
    ).toBeTruthy();
    expect(screen.getByText(/Build: aaaaaaa/)).toBeTruthy();
    expect(screen.getByText(/Source ref: bbbbbbb/)).toBeTruthy();
    // The retired heuristics stay retired.
    expect(screen.queryByText(/one-click updates are coming/)).toBeNull();
    expect(screen.queryByText(/Latest:/)).toBeNull();
    expect(
      screen.queryByText(/Update available on the nightly channel/),
    ).toBeNull();
  });

  test('a behind source checkout whose answering identity matches the view offers Update server checkout', () => {
    renderWith(behindCheckout());
    expect(
      screen.getByRole('button', { name: 'Update server checkout' }),
    ).toBeTruthy();
    // S5 wording, with the checkout count carried by the line, not the button.
    expect(
      screen.getByText(
        'Server checkout is 2 commits behind its configured upstream.',
      ),
    ).toBeTruthy();
    expect(screen.getByText(/Checkout: aaaaaaa/)).toBeTruthy();
    expect(screen.getByText(/Source ref: bbbbbbb/)).toBeTruthy();
  });

  test('a behind checkout under the installed service offers no apply and says how to update instead (#2674)', () => {
    // The exact shape the server writes for a supervised source checkout:
    // the code AND the human remedy, on an otherwise apply-eligible compare.
    renderWith(
      behindCheckout({
        selfUpdateUnavailableCode: 'service-managed',
        selfUpdateUnavailableReason:
          'this server runs under the installed Station service, which restarts it on exit. Stop the service with "station service stop", run "station upgrade", then start it again with "station service start"',
      }),
    );
    expect(
      screen.queryByRole('button', { name: 'Update server checkout' }),
    ).toBeNull();
    expect(
      screen.getByText(
        /Server update cannot be applied from here: this server runs under the installed Station service/,
      ).textContent,
    ).toContain('"station service stop", run "station upgrade"');
    // The comparison facts are still reported; only the apply is withheld.
    expect(
      screen.getByText(
        'Server checkout is 2 commits behind its configured upstream.',
      ),
    ).toBeTruthy();
  });

  test('a refusal reason with a code this client does not know still closes the apply offer', () => {
    renderWith(
      behindCheckout({
        selfUpdateUnavailableCode: null,
        selfUpdateUnavailableReason: 'a future refusal',
      }),
    );
    expect(
      screen.queryByRole('button', { name: 'Update server checkout' }),
    ).toBeNull();
    expect(
      screen.getByText(
        'Server update cannot be applied from here: a future refusal.',
      ),
    ).toBeTruthy();
  });

  test('an unknown-provenance server renders the explicit refusal with its message collapsed into Technical details', () => {
    renderWith({
      installKind: 'unknown',
      updateAvailable: false,
      message:
        'This install carries no update provenance, so updates cannot be checked from here.',
      technicalDetail:
        'no git checkout and no station-nightly-source.json build stamp near /bundle/dist-server',
      provenanceIssue: 'missing',
    });
    // P2 refusal copy, not the server message, is the main explanation.
    expect(
      screen.getByText(
        'This server has no install record, so Station can’t check for updates. Update it with the method that installed it.',
      ),
    ).toBeTruthy();
    // No provenance fields → no meta row at all, not empty labels.
    expect(screen.queryByText(/Current:/)).toBeNull();
    expect(screen.queryByText(/Branch:/)).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Update server checkout' }),
    ).toBeNull();
    // The server's own words survive only inside the CLOSED disclosure:
    // present in the DOM as escaped text, visually collapsed.
    const disclosed = screen.getByText(
      'This install carries no update provenance, so updates cannot be checked from here.',
    );
    const disclosure = disclosed.closest('details');
    expect(disclosure).toBeTruthy();
    expect(disclosure?.open).toBe(false);
    fireEvent.click(screen.getByText('Technical details'));
    expect(disclosure?.open).toBe(true);
    expect(
      screen.getByText(
        'no git checkout and no station-nightly-source.json build stamp near /bundle/dist-server',
      ),
    ).toBeTruthy();
  });

  test('an invalid stamp renders the invalid-provenance copy, distinct from missing', () => {
    renderWith({
      installKind: 'unknown',
      updateAvailable: false,
      message: 'This server’s update provenance is invalid.',
      technicalDetail: 'a build stamp exists at /b/x but is malformed',
      provenanceIssue: 'invalid-stamp',
    });
    expect(
      screen.getByText(
        'This server’s install record is invalid, so Station can’t check for updates. Update it with the method that installed it.',
      ),
    ).toBeTruthy();
    expect(
      screen.queryByText(
        'This server has no install record, so Station can’t check for updates.',
      ),
    ).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Update server checkout' }),
    ).toBeNull();
  });

  test('remoteUnreachable renders the failed-check sentence as a warning, not an error or an up-to-date claim', () => {
    renderWith({
      installKind: 'desktop-bundle',
      applyMethod: 'reinstall',
      channel: 'nightly',
      branch: 'main',
      currentHash: 'aaaaaaa',
      updateAvailable: false,
      remoteUnreachable: true,
      message: 'Could not reach https://github.com/kontourai/station.git.',
    });
    const message = screen.getByText(
      "Could not check the server's update source. Update availability is unknown.",
    );
    expect(message.className).toContain('settings__update-msg--warning');
    // No false "matches" claim while the remote is unknown.
    expect(screen.queryByText(/matches/)).toBeNull();
    expect(screen.queryByText(/Up to date/)).toBeNull();
    // The server's unreachable detail is disclosed, not shown as the verdict.
    fireEvent.click(screen.getByText('Technical details'));
    expect(
      screen.getByText(
        'Could not reach https://github.com/kontourai/station.git.',
      ),
    ).toBeTruthy();
  });
});

describe('comparison-priority matrix (update-ux PR4)', () => {
  test('an HTTP failure beats cached facts: failed check, error tone, no apply', () => {
    queryState.data = behindCheckout();
    queryState.error = new Error('HTTP 503');
    render(
      <CoreUpdateCheck
        apiBase="http://localhost:3141"
        context={makeContext()}
      />,
    );
    const line = screen.getByText(
      "Could not check the server's update source. Update availability is unknown.",
    );
    expect(line.className).toContain('settings__update-msg--error');
    expect(
      screen.queryByRole('button', { name: 'Update server checkout' }),
    ).toBeNull();
    fireEvent.click(screen.getByText('Technical details'));
    expect(screen.getByText('HTTP 503')).toBeTruthy();
  });

  test('noUpstream renders the muted no-upstream sentence', () => {
    renderWith({
      installKind: 'source-checkout',
      applyMethod: 'git-pull',
      branch: 'main',
      currentHash: 'aaaaaaa',
      updateAvailable: false,
      noUpstream: true,
    });
    const line = screen.getByText(
      'No upstream is configured for this server checkout.',
    );
    expect(line.className).not.toContain('settings__update-msg--success');
    expect(
      screen.queryByRole('button', { name: 'Update server checkout' }),
    ).toBeNull();
  });

  test('diverged beats behind: manual resolution required, no apply offer', () => {
    renderWith(behindCheckout({ behind: 3, ahead: 2 }));
    expect(
      screen.getByText(
        'Server checkout has diverged from its upstream. Manual resolution is required.',
      ),
    ).toBeTruthy();
    expect(
      screen.queryByRole('button', { name: 'Update server checkout' }),
    ).toBeNull();
  });

  test('ahead-only renders the ahead sentence with no apply offer', () => {
    renderWith(behindCheckout({ behind: 0, ahead: 4, updateAvailable: false }));
    expect(
      screen.getByText(
        'Server checkout is 4 commits ahead of its configured upstream.',
      ),
    ).toBeTruthy();
    expect(
      screen.queryByRole('button', { name: 'Update server checkout' }),
    ).toBeNull();
  });

  test('a matching checkout renders the success sentence with the glyph', () => {
    renderWith(
      behindCheckout({
        behind: 0,
        remoteHash: 'aaaaaaa',
        updateAvailable: false,
      }),
    );
    expect(
      screen.getByText('Server checkout matches its configured upstream.'),
    ).toBeTruthy();
    expect(
      screen.getByText('Server checkout matches its configured upstream.')
        .className,
    ).toContain('settings__update-msg--success');
    expect(
      screen.queryByRole('button', { name: 'Update server checkout' }),
    ).toBeNull();
  });

  test('a matching stamp renders S9, never an update claim', () => {
    renderWith({
      installKind: 'desktop-bundle',
      applyMethod: 'reinstall',
      channel: 'nightly',
      currentHash: 'aaaaaaa',
      remoteHash: 'aaaaaaa',
      updateAvailable: false,
    });
    expect(
      screen.getByText('This build matches the configured source ref.'),
    ).toBeTruthy();
    expect(
      screen.queryByRole('button', { name: 'Update server checkout' }),
    ).toBeNull();
  });

  test('missing comparison facts render no claim and no success icon', () => {
    renderWith({
      installKind: 'desktop-bundle',
      applyMethod: 'reinstall',
      channel: 'nightly',
      updateAvailable: true,
    });
    expect(screen.queryByText(/matches/)).toBeNull();
    expect(screen.queryByText(/differs/)).toBeNull();
    expect(document.querySelector('.settings__update-msg--success')).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Update server checkout' }),
    ).toBeNull();
  });

  test('an unknown applyMethod never renders an apply button', () => {
    renderWith(
      behindCheckout({
        applyMethod: 'carrier-pigeon' as CoreUpdateStatus['applyMethod'],
      }),
    );
    expect(
      screen.queryByRole('button', { name: 'Update server checkout' }),
    ).toBeNull();
  });

  test('an answering identity that does not match the view is no apply offer', () => {
    renderWith(
      behindCheckout({
        serverIdentity: {
          instanceId: 'different-instance',
          bootId: '22222222-2222-4222-8222-222222222222',
          sha: 'b'.repeat(40),
        },
      }),
    );
    expect(
      screen.getByText(
        'Server checkout is 2 commits behind its configured upstream.',
      ),
    ).toBeTruthy();
    expect(
      screen.queryByRole('button', { name: 'Update server checkout' }),
    ).toBeNull();
  });

  test('a legacy server with no installKind at all renders comparison facts, not a refusal or an apply offer', () => {
    // Pre-#1624 wire shape: counts only. This pins TWO boundaries at once:
    // the refusal branch must key on provenanceIssue/'unknown' and never on
    // an absent installKind (widening it to `installKind == null` reds this
    // test), and the missing response identity still earns no apply offer.
    renderWith(
      {
        branch: 'main',
        currentHash: 'aaaaaaa',
        remoteHash: 'bbbbbbb',
        behind: 2,
        ahead: 0,
        updateAvailable: true,
      },
      makeContext(),
    );
    expect(
      screen.getByText(
        'Server checkout is 2 commits behind its configured upstream.',
      ),
    ).toBeTruthy();
    expect(
      screen.queryByText(
        'This server has no install record, so Station can’t check for updates. Update it with the method that installed it.',
      ),
    ).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Update server checkout' }),
    ).toBeNull();
  });

  test('an identity refetch onto a NEW boot invalidates the apply offer on the cached comparison', () => {
    // Same selection, cached comparison in hand: the server restarts and the
    // view's correlated identity refetches onto a NEW boot while the cached
    // status still claims the OLD one. The gate compares the view identity
    // the check answered with — a boot mismatch closes the apply offer even
    // though the comparison counts still read as current.
    const before = makeContext();
    const rendered = renderWith(behindCheckout(), before);
    expect(
      screen.getByRole('button', { name: 'Update server checkout' }),
    ).toBeTruthy();

    const restarted = makeContext({
      identity: {
        ...VIEW_IDENTITY,
        bootId: '22222222-2222-4222-8222-222222222222',
      },
    });
    rendered.rerender(
      <CoreUpdateCheck apiBase="http://localhost:3141" context={restarted} />,
    );
    expect(
      screen.queryByRole('button', { name: 'Update server checkout' }),
    ).toBeNull();
    // The comparison facts remain visible — only the offer is invalidated.
    expect(
      screen.getByText(
        'Server checkout is 2 commits behind its configured upstream.',
      ),
    ).toBeTruthy();
  });

  test('an older server with no response identity keeps its comparison facts but earns no apply offer', () => {
    renderWith(behindCheckout({ serverIdentity: null }));
    expect(
      screen.getByText(
        'Server checkout is 2 commits behind its configured upstream.',
      ),
    ).toBeTruthy();
    expect(
      screen.queryByRole('button', { name: 'Update server checkout' }),
    ).toBeNull();
  });

  test('a stale scope renders the cached result as explicitly historical and unactionable', () => {
    renderWith(behindCheckout(), makeContext({ isCurrent: () => false }));
    expect(
      screen.getByText(/Last checked .*\. This result may be outdated\./),
    ).toBeTruthy();
    expect(
      screen.queryByRole('button', { name: 'Update server checkout' }),
    ).toBeNull();
    // The historical result does not speak with the current checkout's voice.
    expect(
      screen.queryByText(
        'Server checkout is 2 commits behind its configured upstream.',
      ),
    ).toBeNull();
  });

  test('a disconnected server renders the cached result as historical too', () => {
    renderWith(behindCheckout(), makeContext({ reachability: 'unavailable' }));
    expect(screen.getByText(/This result may be outdated\./)).toBeTruthy();
    expect(
      screen.queryByRole('button', { name: 'Update server checkout' }),
    ).toBeNull();
  });
});

/**
 * 6-OPS-44. A `git ls-remote` against a cold remote took ~30 s in the audit,
 * and for that whole window the card replaced its facts with one disabled
 * "Checking…" — so the user LOST the answer they already had in order to be
 * told an answer was coming.
 */
describe('re-check keeps the last known state (6-OPS-44)', () => {
  const KNOWN: CoreUpdateStatus = behindCheckout({
    channel: 'nightly',
    behind: 0,
    remoteHash: 'aaaaaaa',
    updateAvailable: false,
  });

  test('a first check with nothing known shows the wait alone', () => {
    queryState.isFetching = true;
    queryState.data = undefined;
    render(<CoreUpdateCheck apiBase="http://localhost:3141" />);
    expect(
      screen.getByLabelText('Checking the connected server’s update source'),
    ).toBeTruthy();
    expect(screen.queryByText(/Update channel/)).toBeNull();
    expect(screen.queryByText(/Showing the result from/)).toBeNull();
    queryState.isFetching = false;
  });

  test('a RE-check annotates the known state instead of replacing it', () => {
    queryState.isFetching = false;
    const context = makeContext();
    const { rerender } = renderWith(KNOWN, context);
    expect(
      screen.getByText(/Update channel: nightly \(set at install\)/),
    ).toBeTruthy();

    // The transition under test: the same card, now refetching.
    queryState.isFetching = true;
    rerender(
      <CoreUpdateCheck apiBase="http://localhost:3141" context={context} />,
    );

    expect(
      screen.getByText(/Update channel: nightly \(set at install\)/),
    ).toBeTruthy();
    expect(screen.getByText(/Checkout: aaaaaaa/)).toBeTruthy();
    expect(screen.getByText(/Showing the result from/).textContent).toMatch(
      /Showing the result from/,
    );
    // The skeleton is for a wait with nothing to preserve; this is not one.
    expect(screen.queryByLabelText('Checking for updates')).toBeNull();
    queryState.isFetching = false;
  });
});

describe('scope binding (update-ux PR4)', () => {
  function renderWithScope(context: ConnectedServerUpdateContext) {
    queryState.data = behindCheckout();
    return render(
      <CoreUpdateCheck apiBase="http://localhost:3141" context={context} />,
    );
  }

  test('A→B on the same URL resets restart state, and B never shows A’s accepted update', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(STARTED_AT);
    const contextA = makeContext({ scopeKey: 'scope-a' });
    const rendered = renderWithScope(contextA);
    act(() => {
      applyOptions?.onSuccess?.({
        success: true,
        restarting: true,
        restart: expectedRestart(),
      });
    });
    expect(
      screen.getByText('Server restart started. Verifying the expected build…'),
    ).toBeTruthy();

    // Same URL, a different selected profile: the scope changes even though
    // apiBase does not.
    const contextB = makeContext({ scopeKey: 'scope-b' });
    rendered.rerender(
      <CoreUpdateCheck apiBase="http://localhost:3141" context={contextB} />,
    );
    expect(screen.queryByText(/Server restart started/)).toBeNull();
    expect(screen.queryByText(/Server update verified/)).toBeNull();

    // A's watchdog verdict lands after the switch: it must not speak for B.
    requestCoreUpdateRestartStatus.mockResolvedValue(
      restartStatus('verified', expectedRestart()),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_500);
    });
    expect(queryState.refetch).not.toHaveBeenCalled();
    expect(screen.queryByText(/Server update verified/)).toBeNull();
  });

  test('A→B→A leaves no transient state from either earlier scope', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(STARTED_AT);
    const contextA = makeContext({ scopeKey: 'scope-a' });
    const rendered = renderWithScope(contextA);
    // A accepts a background rebuild (updating): the rebuilding state shows
    // persistently under A.
    act(() => {
      applyOptions?.onSuccess?.({ success: true, updating: true });
    });
    expect(
      screen.getByText(
        'Updating — Station is rebuilding from source and will restart when complete.',
      ),
    ).toBeTruthy();

    const contextB = makeContext({ scopeKey: 'scope-b' });
    rendered.rerender(
      <CoreUpdateCheck apiBase="http://localhost:3141" context={contextB} />,
    );
    expect(
      screen.queryByText(/Updating — Station is rebuilding from source/),
    ).toBeNull();

    // Back to A: a fresh A scope starts with no rebuilding state either.
    rendered.rerender(
      <CoreUpdateCheck apiBase="http://localhost:3141" context={contextA} />,
    );
    expect(
      screen.queryByText(/Updating — Station is rebuilding from source/),
    ).toBeNull();
    expect(screen.queryByText(/Server restart started/)).toBeNull();
  });

  test('an accepted POST whose scope is superseded before its completion shows nothing in the new scope', async () => {
    const contextA = makeContext({ scopeKey: 'scope-a' });
    const rendered = renderWithScope(contextA);
    act(() => {
      applyOptions?.onSuccess?.({ success: true, updating: true });
    });
    expect(
      screen.getByText(
        'Updating — Station is rebuilding from source and will restart when complete.',
      ),
    ).toBeTruthy();
    const contextB = makeContext({ scopeKey: 'scope-b' });
    rendered.rerender(
      <CoreUpdateCheck apiBase="http://localhost:3141" context={contextB} />,
    );
    // The completion now belongs to B's render: without the originating-scope
    // binding it would re-present A's rebuild as B's state.
    const refetchesBeforeSupersededCompletion = vi.mocked(queryState.refetch)
      .mock.calls.length;
    act(() => {
      applyOptions?.onSuccess?.({ success: true, updating: true });
    });
    expect(
      screen.queryByText(/Updating — Station is rebuilding from source/),
    ).toBeNull();
    expect(queryState.refetch).toHaveBeenCalledTimes(
      refetchesBeforeSupersededCompletion,
    );
  });
});

describe('git-based checkout apply flow (#1624, update-ux PR4)', () => {
  function renderRestartingUpdate() {
    return renderWith(behindCheckout({ behind: 1 }));
  }

  function beginRestart(restart = expectedRestart()) {
    act(() => {
      applyOptions?.onSuccess?.({ success: true, restarting: true, restart });
    });
  }

  test('a successful POST acceptance never renders verified success without the watchdog verdict', () => {
    vi.useFakeTimers();
    vi.setSystemTime(STARTED_AT);
    renderRestartingUpdate();
    beginRestart();
    expect(
      screen.getByText('Server restart started. Verifying the expected build…'),
    ).toBeTruthy();
    expect(screen.queryByText(/Server update verified/)).toBeNull();
    expect(document.querySelector('.settings__update-msg--success')).toBeNull();
  });

  test('aborts a never-resolving watchdog-status request at the authoritative deadline', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(STARTED_AT);
    let signal: AbortSignal | undefined;
    requestCoreUpdateRestartStatus.mockImplementation(
      (_apiBase: string, requestSignal: AbortSignal) =>
        new Promise<CoreUpdateRestartStatus>((_resolve, reject) => {
          signal = requestSignal;
          requestSignal.addEventListener('abort', () => {
            reject(new DOMException('aborted', 'AbortError'));
          });
        }),
    );
    renderRestartingUpdate();
    beginRestart();
    await act(async () => {});

    expect(signal?.aborted).toBe(false);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(95_000);
    });

    expect(signal?.aborted).toBe(true);
    expect(
      screen.getByText(/Could not verify the expected server after restart/),
    );
    expect(queryState.refetch).not.toHaveBeenCalled();
    fireEvent.click(
      screen.getByRole('button', { name: 'Check for server updates' }),
    );
    expect(
      screen.queryByText(/Could not verify the expected server after restart/),
    ).toBeNull();
  });

  test('only accepts a matching durable verified watchdog record, never a stale 200-equivalent', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(STARTED_AT);
    requestCoreUpdateRestartStatus.mockResolvedValue(
      restartStatus('verified', expectedRestart({ expectedHash: 'oldhash' })),
    );
    renderRestartingUpdate();
    beginRestart();
    await act(async () => {});

    expect(
      screen.getByText(/Could not verify the expected server after restart/),
    );
    expect(queryState.refetch).not.toHaveBeenCalled();
  });

  test('refreshes only after the matching watchdog writes verified, then shows the verified build', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(STARTED_AT);
    const expected = expectedRestart();
    requestCoreUpdateRestartStatus
      .mockResolvedValueOnce(restartStatus('pending', expected))
      .mockResolvedValueOnce(restartStatus('verified', expected));
    renderRestartingUpdate();
    beginRestart(expected);
    await act(async () => {});
    expect(
      screen.getByText('Server restart started. Verifying the expected build…'),
    ).toBeTruthy();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_500);
    });

    expect(queryState.refetch).toHaveBeenCalled();
    expect(screen.queryByText(/Verifying the expected build/)).toBeNull();
    expect(screen.getByText(/Server update verified: bbbbbbb\./)).toBeTruthy();
  });

  test('surfaces a durable watchdog failure rather than retrying it as health', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(STARTED_AT);
    requestCoreUpdateRestartStatus.mockResolvedValue(restartStatus('failed'));
    renderRestartingUpdate();
    beginRestart();
    await act(async () => {});

    expect(
      screen.getByText(/Could not verify the expected server after restart/),
    );
    expect(queryState.refetch).not.toHaveBeenCalled();
  });

  test('aborts and ignores a late status result when apiBase changes', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(STARTED_AT);
    let resolveStatus: ((status: CoreUpdateRestartStatus) => void) | undefined;
    let signal: AbortSignal | undefined;
    requestCoreUpdateRestartStatus.mockImplementation(
      (_apiBase: string, requestSignal: AbortSignal) =>
        new Promise<CoreUpdateRestartStatus>((resolve) => {
          signal = requestSignal;
          resolveStatus = resolve;
        }),
    );
    const rendered = renderRestartingUpdate();
    beginRestart();
    await act(async () => {});

    rendered.rerender(
      <CoreUpdateCheck
        apiBase="http://localhost:4141"
        context={makeContext()}
      />,
    );
    expect(signal?.aborted).toBe(true);
    expect(screen.queryByText(/Verifying the expected build/)).toBeNull();
    expect(
      screen.queryByText(/Could not verify the expected server after restart/),
    ).toBeNull();
    await act(async () => {
      resolveStatus?.(restartStatus('verified'));
    });

    expect(queryState.refetch).not.toHaveBeenCalled();
    expect(requestCoreUpdateRestartStatus).toHaveBeenCalledWith(
      'http://localhost:3141',
      signal,
    );
  });

  test('rejects a malformed terminal result from the SDK boundary', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(STARTED_AT);
    requestCoreUpdateRestartStatus.mockResolvedValue({
      status: 'verified',
      ...expectedRestart(),
    } as never);
    renderRestartingUpdate();
    beginRestart();
    await act(async () => {});

    expect(
      screen.getByText(/Could not verify the expected server after restart/),
    );
    expect(queryState.refetch).not.toHaveBeenCalled();
  });

  test('aborts an in-flight status request when the user rechecks', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(STARTED_AT);
    let signal: AbortSignal | undefined;
    requestCoreUpdateRestartStatus.mockImplementation(
      (_apiBase: string, requestSignal: AbortSignal) =>
        new Promise<CoreUpdateRestartStatus>(() => {
          signal = requestSignal;
        }),
    );
    renderRestartingUpdate();
    beginRestart();
    await act(async () => {});

    fireEvent.click(
      screen.getByRole('button', { name: 'Check for server updates' }),
    );
    expect(signal?.aborted).toBe(true);
    expect(screen.queryByText(/Verifying the expected build/)).toBeNull();
  });

  test('aborts an in-flight status request on unmount', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(STARTED_AT);
    let signal: AbortSignal | undefined;
    requestCoreUpdateRestartStatus.mockImplementation(
      (_apiBase: string, requestSignal: AbortSignal) =>
        new Promise<CoreUpdateRestartStatus>(() => {
          signal = requestSignal;
        }),
    );
    const rendered = renderRestartingUpdate();
    beginRestart();
    await act(async () => {});

    rendered.unmount();
    expect(signal?.aborted).toBe(true);
  });
});

/**
 * Epic #2144 slice 6 item C. The channel used to appear as a bare
 * `Channel: nightly` inside the compact fact run, with NOTHING at all when
 * the install had no stamp — indistinguishable from not having checked. It
 * now states its provenance and answers the absent case out loud, and it is
 * read-only: switching channels means reinstalling.
 */
describe('the update channel row', () => {
  test('names the stamped channel and where it came from', () => {
    renderWith(behindCheckout({ channel: 'nightly' }));
    expect(
      screen.getByText('Update channel: nightly (set at install)'),
    ).toBeTruthy();
  });

  test('says so when this install records no channel', () => {
    // A source checkout, and any hand-copied bundle, has no installer stamp
    // — `readNightlySourceStamp` returns null rather than guessing one.
    const status = behindCheckout();
    expect(status.channel).toBeUndefined();
    renderWith(status);
    expect(
      screen.getByText('Update channel: Not recorded for this install'),
    ).toBeTruthy();
  });

  test('offers no way to change it', () => {
    renderWith(behindCheckout({ channel: 'stable' }));
    const row = screen
      .getByText('Update channel: stable (set at install)')
      .closest('div')!;
    expect(row.querySelector('select')).toBeNull();
    expect(row.querySelector('button')).toBeNull();
    expect(row.querySelector('input')).toBeNull();
  });

  test('claims nothing before a check has answered', () => {
    queryState.isFetching = true;
    queryState.data = undefined;
    render(<CoreUpdateCheck apiBase="http://localhost:3141" />);
    expect(screen.queryByText(/Update channel/)).toBeNull();
    queryState.isFetching = false;
  });

  test('the channel is not also printed by the compact fact run', () => {
    renderWith(behindCheckout({ channel: 'nightly' }));
    expect(screen.queryByText(/·\s*Channel: nightly/)).toBeNull();
    expect(screen.getAllByText(/nightly/)).toHaveLength(1);
  });
});

describe('a prebuilt release archive (#2675 D3)', () => {
  const REQUEST_ID = '0f8b7a1e-2f4c-4d7a-9b1e-3c5d7f9a1b2c';

  /** The shape the server writes for a launcher-run archive. */
  function archiveService(
    overrides: Partial<CoreUpdateStatus> = {},
  ): CoreUpdateStatus {
    return {
      installKind: 'archive-service',
      applyMethod: 'service-update',
      channel: 'preview',
      currentVersion: '0.8.0-preview.1',
      latestVersion: '0.8.0-preview.2',
      releaseCheck: 'verified',
      updateAvailable: true,
      serverIdentity: ANSWER_IDENTITY,
      provenanceIssue: null,
      technicalDetail: null,
      selfUpdateUnavailableReason: null,
      selfUpdateUnavailableCode: null,
      serviceUpdate: { state: 'idle' },
      ...overrides,
    };
  }

  test('a verified newer release offers the service update, with versions and no source-update copy', () => {
    renderWith(archiveService());
    expect(screen.getByRole('button', { name: 'Update server' })).toBeTruthy();
    // The header carries the comparison: a badge and "current → latest",
    // each version once, with no sentence restating them.
    expect(badgeText()).toBe('Update available');
    expect(versionLine()).toBe('0.8.0-preview.1 → to 0.8.0-preview.2');
    expect(screen.queryByText(/is available/)).toBeNull();
    expect(screen.queryByText(/Version: /)).toBeNull();
    expect(screen.queryByText(/Latest release: /)).toBeNull();
    expect(
      screen.getByText(/Update channel: preview \(set at install\)/),
    ).toBeTruthy();
    expect(inDetails(screen.getByText(/Update channel/))).toBe(true);
    expect(screen.queryByText(/[Ss]ource update/)).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Update server checkout' }),
    ).toBeNull();
  });

  test('the newest release reads as up to date, in the success voice, with no apply', () => {
    renderWith(
      archiveService({
        latestVersion: '0.8.0-preview.1',
        updateAvailable: false,
      }),
    );
    expect(badgeText()).toBe('Up to date');
    expect(
      document.querySelector('header [role="status"] .status-pill--positive'),
    ).not.toBeNull();
    // Latest equals current: the version is stated once, with no arrow.
    expect(versionLine()).toBe('0.8.0-preview.1');
    expect(
      screen.queryByRole('button', { name: /^Update server$/ }),
    ).toBeNull();
  });

  test.each([
    ['unverified', 'unverified'],
    ['not recorded', 'not-recorded'],
    ['unreachable', 'unreachable'],
    ['not yet run', undefined],
  ] as const)(
    'a release check that is %s claims no status, even with equal versions',
    (_name, releaseCheck) => {
      renderWith(
        archiveService({
          latestVersion: '0.8.0-preview.1',
          releaseCheck,
          updateAvailable: false,
        }),
      );
      expect(badgeText()).toBe('');
      expect(screen.queryByText('Up to date')).toBeNull();
    },
  );

  test('the badge names a failed check, an unreachable server and a stuck update, and nothing when superseded', () => {
    queryState.data = archiveService();
    queryState.error = new Error('HTTP 503');
    const view = render(
      <CoreUpdateCheck
        apiBase="http://localhost:3141"
        context={makeContext()}
      />,
    );
    expect(badgeText()).toBe('Check failed');
    queryState.error = null;

    view.rerender(
      <CoreUpdateCheck
        apiBase="http://localhost:3141"
        context={makeContext({ reachability: 'unavailable' })}
      />,
    );
    expect(badgeText()).toBe('Unavailable');

    queryState.data = archiveService({
      serviceUpdate: {
        state: 'needs-operator',
        requestId: REQUEST_ID,
        fromVersion: '0.8.0-preview.1',
        targetVersion: '0.8.0-preview.2',
        reason: 'prepared-timeout',
        restoreAttempts: 3,
        finishedAt: '2026-09-27T12:00:00.000Z',
      },
    });
    view.rerender(
      <CoreUpdateCheck
        apiBase="http://localhost:3141"
        context={makeContext()}
      />,
    );
    expect(badgeText()).toBe('Needs operator');

    // Another selection: the cached comparison and progress are history.
    view.rerender(
      <CoreUpdateCheck
        apiBase="http://localhost:3141"
        context={makeContext({ isCurrent: () => false })}
      />,
    );
    expect(badgeText()).toBe('');
  });

  test('an archive no launcher runs says how to update instead of offering it', () => {
    renderWith(
      archiveService({
        installKind: 'archive',
        applyMethod: 'station-upgrade',
        serviceUpdate: undefined,
        selfUpdateUnavailableReason:
          'this server is not run by the Station service’s launcher, so it cannot update itself; update it on the host with "station upgrade"',
      }),
    );
    expect(screen.queryByRole('button', { name: /Update server/ })).toBeNull();
    expect(
      screen.getByText(
        /Server update cannot be applied from here: this server is not run by/,
      ).textContent,
    ).toContain('"station upgrade"');
  });

  test('a manifest that did not verify is an error, never an update or up-to-date claim', () => {
    renderWith(
      archiveService({
        latestVersion: undefined,
        releaseCheck: 'unverified',
        updateAvailable: false,
        message:
          'The preview release manifest did not verify against Station’s pinned signing keys.',
        technicalDetail: 'manifest signature did not verify',
      }),
    );
    const line = screen.getByText(
      /did not verify against Station’s signing keys/,
    );
    expect(line.className).toContain('settings__update-msg--error');
    expect(screen.queryByRole('button', { name: /Update server/ })).toBeNull();
    expect(screen.queryByText(/newest preview release/)).toBeNull();
  });

  test('an update already under way closes the offer and is polled', () => {
    renderWith(
      archiveService({
        serviceUpdate: {
          state: 'updating',
          requestId: REQUEST_ID,
          phase: 'trial',
          fromVersion: '0.8.0-preview.1',
          targetVersion: '0.8.0-preview.2',
          attempts: 1,
        },
      }),
    );
    expect(
      screen.queryByRole('button', { name: /^Update server$/ }),
    ).toBeNull();
    expect(
      screen.getByText(
        'Trying Station 0.8.0-preview.2 (attempt 1). The server restarts during the trial.',
      ),
    ).toBeTruthy();
    expect(serviceProgressOptions?.enabled).toBe(true);
  });

  test('an accepted apply follows its request until the correlated outcome, then re-checks', () => {
    const view = renderWith(archiveService());
    expect(serviceProgressOptions?.enabled).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Update server' }));
    fireEvent.click(screen.getByRole('button', { name: 'Update and restart' }));
    act(() => {
      applyOptions?.onSuccess?.({
        success: true,
        serviceUpdate: { requestId: REQUEST_ID },
      });
    });
    expect(serviceProgressOptions?.enabled).toBe(true);
    // No progress yet, a stage in flight, and an earlier update's finished
    // record all keep the poll going.
    expect(serviceProgressOptions?.refetchInterval(undefined)).toBe(2_000);
    expect(
      serviceProgressOptions?.refetchInterval({
        state: 'staging',
        requestId: REQUEST_ID,
      }),
    ).toBe(2_000);
    const earlier: ServiceUpdateProgress = {
      state: 'committed',
      requestId: '11111111-2222-4333-8444-555555555555',
      fromVersion: '0.8.0-preview.0',
      targetVersion: '0.8.0-preview.1',
      finishedAt: '2026-09-01T00:00:00.000Z',
    };
    expect(serviceProgressOptions?.refetchInterval(earlier)).toBe(2_000);

    serviceProgressState.data = { state: 'staging', requestId: REQUEST_ID };
    view.rerender(
      <CoreUpdateCheck
        apiBase="http://localhost:3141"
        context={makeContext()}
      />,
    );
    expect(
      screen.getByText('Downloading and verifying the release…'),
    ).toBeTruthy();
    // The offer stays closed while this request is followed.
    expect(
      screen.queryByRole('button', { name: /^Update server$/ }),
    ).toBeNull();
    expect(queryState.refetch).not.toHaveBeenCalled();

    const outcome: ServiceUpdateProgress = {
      state: 'rolled-back',
      requestId: REQUEST_ID,
      fromVersion: '0.8.0-preview.1',
      targetVersion: '0.8.0-preview.2',
      reason: 'prepared-timeout',
      finishedAt: '2026-09-27T12:00:00.000Z',
    };
    expect(serviceProgressOptions?.refetchInterval(outcome)).toBe(false);
    serviceProgressState.data = outcome;
    view.rerender(
      <CoreUpdateCheck
        apiBase="http://localhost:3141"
        context={makeContext()}
      />,
    );
    const rolledBack = screen.getByText(
      /The update to 0\.8\.0-preview\.2 was rolled back: the new version did not become ready in time\. The server runs 0\.8\.0-preview\.1/,
    );
    expect(rolledBack.className).toContain('settings__update-msg--warning');
    expect(queryState.refetch).toHaveBeenCalledTimes(1);
    // The accepted POST no longer styles anything, and the pre-update
    // comparison earns no offer until the re-check it triggered answers.
    expect(applyReset).toHaveBeenCalledTimes(1);
    expect(
      screen.queryByRole('button', { name: /^Update server$/ }),
    ).toBeNull();
    queryState.dataUpdatedAt = Date.now() + 1;
    view.rerender(
      <CoreUpdateCheck
        apiBase="http://localhost:3141"
        context={makeContext()}
      />,
    );
    const again = screen.getByRole('button', {
      name: 'Update server',
    }) as HTMLButtonElement;
    expect(again.disabled).toBe(false);
  });

  test('an update that could not be rolled back says how to choose the data, never to restart, and offers no apply', () => {
    renderWith(
      archiveService({
        serviceUpdate: {
          state: 'needs-operator',
          requestId: REQUEST_ID,
          fromVersion: '0.8.0-preview.1',
          targetVersion: '0.8.0-preview.2',
          reason: 'prepared-timeout',
          restoreAttempts: 3,
          finishedAt: '2026-09-27T12:00:00.000Z',
        },
      }),
    );
    const line = screen.getByText(/didn’t finish/);
    expect(line.className).toContain('settings__update-msg--error');
    expect(line.textContent).toContain('Don’t restart Station');
    expect(line.textContent).toContain('choose which data to use');
    expect(line.textContent).not.toContain('service start');
    expect(screen.queryByText(/cannot be read/)).toBeNull();
    expect(
      screen.queryByRole('button', { name: /^Update server$/ }),
    ).toBeNull();
  });

  test('says what the copies kept from failed updates take up, and where they are', () => {
    renderWith(
      archiveService({
        keptHomeData: {
          path: '/srv/station/service/kept-data',
          bytes: 35_000_000,
        },
      }),
    );
    const line = screen.getByText(/Copies of your data from failed updates/);
    expect(line.textContent).toContain('33.4 MB');
    expect(line.textContent).toContain('/srv/station/service/kept-data');
  });

  test('following an update expires on a timer whatever the last state, and says where to look', () => {
    vi.useFakeTimers({ now: new Date('2026-09-27T12:00:00.000Z') });
    const view = renderWith(archiveService());
    fireEvent.click(screen.getByRole('button', { name: 'Update server' }));
    fireEvent.click(screen.getByRole('button', { name: 'Update and restart' }));
    act(() => {
      applyOptions?.onSuccess?.({
        success: true,
        serviceUpdate: { requestId: REQUEST_ID },
      });
    });
    // The last read is one this card cannot correlate: it would otherwise be
    // followed forever.
    serviceProgressState.data = { state: 'idle' };
    view.rerender(
      <CoreUpdateCheck
        apiBase="http://localhost:3141"
        context={makeContext()}
      />,
    );
    expect(serviceProgressOptions?.enabled).toBe(true);
    expect(screen.queryByText(/stopped following the update/)).toBeNull();
    // 45 minutes (SERVICE_UPDATE_FOLLOW_MS), with nothing else re-rendering.
    act(() => {
      vi.advanceTimersByTime(45 * 60 * 1000);
    });
    expect(
      screen.getByText(/stopped following the update/).textContent,
    ).toContain('station service status --instance=view-instance');
    expect(serviceProgressOptions?.enabled).toBe(false);
    // A manual re-check clears it.
    fireEvent.click(
      screen.getByRole('button', { name: 'Check for server updates' }),
    );
    expect(screen.queryByText(/stopped following the update/)).toBeNull();
  });

  test('the badge keeps reporting a followed update while its restart drops the connection', () => {
    const view = renderWith(archiveService());
    fireEvent.click(screen.getByRole('button', { name: 'Update server' }));
    fireEvent.click(screen.getByRole('button', { name: 'Update and restart' }));
    act(() => {
      applyOptions?.onSuccess?.({
        success: true,
        serviceUpdate: { requestId: REQUEST_ID },
      });
    });
    serviceProgressState.data = {
      state: 'updating',
      requestId: REQUEST_ID,
      phase: 'stopping',
      fromVersion: '0.8.0-preview.1',
      targetVersion: '0.8.0-preview.2',
      attempts: 0,
    };
    // The restart takes the server away: the connection reads as checking.
    view.rerender(
      <CoreUpdateCheck
        apiBase="http://localhost:3141"
        context={makeContext({ reachability: 'checking' })}
      />,
    );
    expect(badgeText()).toBe('Updating');
  });

  test('a server that stops answering mid-update says it is restarting, not that the update failed', () => {
    serviceProgressState.data = {
      state: 'updating',
      requestId: REQUEST_ID,
      phase: 'stopping',
      fromVersion: '0.8.0-preview.1',
      targetVersion: '0.8.0-preview.2',
      attempts: 0,
    };
    serviceProgressState.isError = true;
    renderWith(archiveService());
    expect(
      screen.getByText(
        'Stopping Station 0.8.0-preview.1 to switch to 0.8.0-preview.2…',
      ),
    ).toBeTruthy();
    const waiting = screen.getByText(
      /The server is not answering while it restarts/,
    );
    // It names where the real state is when no server can answer.
    expect(waiting.textContent).toContain(
      'station service status --instance=view-instance',
    );
  });
});

describe('download, then a confirmed restart (#3851)', () => {
  const STAGED = '0.8.0-preview.2';
  function stagedService(
    overrides: Partial<CoreUpdateStatus> = {},
  ): CoreUpdateStatus {
    return {
      installKind: 'archive-service',
      applyMethod: 'service-update',
      channel: 'preview',
      currentVersion: '0.8.0-preview.1',
      latestVersion: STAGED,
      releaseCheck: 'verified',
      updateAvailable: true,
      serverIdentity: ANSWER_IDENTITY,
      provenanceIssue: null,
      technicalDetail: null,
      selfUpdateUnavailableReason: null,
      selfUpdateUnavailableCode: null,
      serviceUpdate: { state: 'idle' },
      stagedUpdates: true,
      ...overrides,
    };
  }
  function pushed(
    progress: ServiceUpdateProgress,
    overrides: Partial<ServerUpdateState> = {},
  ): ServerUpdateState {
    return {
      supported: true,
      currentVersion: '0.8.0-preview.1',
      availability: null,
      progress,
      downloadPolicy: 'after-24h',
      autoDownloadAt: null,
      applyWhenIdle: null,
      ...overrides,
    };
  }
  afterEach(() => {
    serverUpdateQuery.data = undefined;
    serverUpdateActions.length = 0;
    runningTurnsQuery.data = undefined;
    runningTurnsQuery.isSuccess = false;
  });

  test('offers Download, never the one-click update, and downloading restarts nothing', () => {
    serverUpdateQuery.data = pushed({ state: 'idle' });
    renderWith(stagedService());
    expect(
      screen.queryByRole('button', { name: /^Update server$/ }),
    ).toBeNull();
    // One primary action: the header names the version, the button does not.
    expect(primaryActions()).toEqual(['Download server update']);
    expect(versionLine()).toBe(`0.8.0-preview.1 → to ${STAGED}`);
    fireEvent.click(
      screen.getByRole('button', { name: 'Download server update' }),
    );
    expect(serverUpdateActions).toEqual([{ action: 'stage' }]);
  });

  test('the auto-download schedule is one short line, with the date only when not today', () => {
    vi.useFakeTimers({ now: new Date(2026, 9, 28, 9, 0) });
    serverUpdateQuery.data = pushed(
      { state: 'idle' },
      { autoDownloadAt: new Date(2026, 9, 28, 17, 4).toISOString() },
    );
    const view = renderWith(stagedService());
    const today = screen.getByText(/^Auto-downloads /);
    expect(today.textContent).toMatch(/^Auto-downloads at \d{1,2}:04/);
    expect(today.textContent).not.toMatch(/2026|Oct/);
    serverUpdateQuery.data = pushed(
      { state: 'idle' },
      { autoDownloadAt: new Date(2026, 9, 29, 17, 4).toISOString() },
    );
    view.rerender(
      <CoreUpdateCheck
        apiBase="http://localhost:3141"
        context={makeContext()}
      />,
    );
    expect(screen.getByText(/^Auto-downloads /).textContent).toMatch(
      /^Auto-downloads Oct 29, \d{1,2}:04/,
    );
  });

  test('shows measured download bytes while staging, and no Download button', () => {
    serverUpdateQuery.data = pushed({
      state: 'staging',
      requestId: 'r-1',
      intent: 'stage',
      stagePhase: 'downloading',
      downloadedBytes: 25 * 1024 * 1024,
      totalBytes: 100 * 1024 * 1024,
    });
    renderWith(stagedService());
    // A measured download is a progress bar, not a sentence.
    const bar = screen.getByRole('progressbar', {
      name: 'Downloading the update',
    });
    expect(bar.getAttribute('aria-valuenow')).toBe('25');
    expect(bar.getAttribute('aria-valuetext')).toBe('25.0 MB / 100.0 MB (25%)');
    expect(screen.getByText('25.0 MB / 100.0 MB')).toBeTruthy();
    expect(screen.queryByText(/Downloading the release/)).toBeNull();
    expect(badgeText()).toBe('Downloading');
    expect(screen.queryByRole('button', { name: /Download/ })).toBeNull();
    expect(primaryActions()).toEqual([]);
  });

  function requestRestart() {
    serverUpdateQuery.data = pushed({
      state: 'staged',
      requestId: 'download',
      version: STAGED,
      stagedAt: '2026-10-19T10:00:00.000Z',
    });
    runningTurnsQuery.data = { turns: [], hiddenCount: 0 };
    runningTurnsQuery.isSuccess = true;
    const view = renderWith(stagedService());
    fireEvent.click(screen.getByRole('button', { name: 'Restart server' }));
    fireEvent.click(screen.getByRole('button', { name: 'Restart now' }));
    expect(serverUpdateActions).toEqual([{ action: 'apply', version: STAGED }]);
    return (active = true, scopeKey = 'scope-a') =>
      view.rerender(
        <CoreUpdateCheck
          active={active}
          apiBase="http://localhost:3141"
          context={makeContext({ scopeKey })}
        />,
      );
  }

  const stopping = {
    state: 'updating',
    requestId: 'r-applied',
    fromVersion: '0.8.0-preview.1',
    targetVersion: STAGED,
    phase: 'stopping',
    attempts: 0,
  } as const;
  const journey = () =>
    screen.queryByRole('dialog', { name: 'Updating Station' });

  test('only a matching restart expands, even if the last poll still says queued', () => {
    const refresh = requestRestart();
    expect(journey()).toBeNull();
    serverUpdateQuery.data = pushed({ ...stopping, requestId: 'other' });
    refresh();
    expect(journey()).toBeNull();
    serviceProgressState.data = { state: 'queued', requestId: 'r-applied' };
    serverUpdateQuery.data = pushed(stopping);
    refresh();
    expect(journey()).toBeTruthy();
    expect(screen.getByText('Stopping the earlier version')).toBeTruthy();
    const smaller = screen.getByRole('button', { name: 'Make smaller' });
    expect(document.activeElement).toBe(smaller);
    serviceProgressState.data = { ...stopping, phase: 'backing-up' };
    refresh();
    expect(screen.getByText('Saving a copy of your data')).toBeTruthy();
    fireEvent.click(smaller);
    serviceProgressState.data = { ...stopping, phase: 'trial', attempts: 1 };
    refresh();
    expect(journey()).toBeNull();
    expect(screen.getByText(/Trying Station/)).toBeTruthy();
    expect(serverUpdateActions).toHaveLength(1);
  });

  test('a reconnect keeps the attempt and a matching commit dismisses it', () => {
    const refresh = requestRestart();
    serviceProgressState.data = stopping;
    refresh();
    const smaller = screen.getByRole('button', { name: 'Make smaller' });
    serviceProgressState.isError = true;
    refresh();
    expect(document.activeElement).toBe(smaller);
    serviceProgressState.isError = false;
    serviceProgressState.data = { ...stopping, phase: 'trial', attempts: 1 };
    refresh();
    expect(screen.getByText('Starting the new version')).toBeTruthy();
    expect(document.activeElement).toBe(smaller);
    serviceProgressState.data = {
      state: 'committed',
      requestId: stopping.requestId,
      fromVersion: stopping.fromVersion,
      targetVersion: STAGED,
      finishedAt: '2026-10-19T10:01:00.000Z',
    };
    refresh();
    expect(journey()).toBeNull();
    expect(serverUpdateActions).toHaveLength(1);
  });

  test('the same announcement stays compact on another screen', () => {
    serverUpdateQuery.data = pushed(stopping);
    renderWith(stagedService());
    expect(screen.getByText(/Stopping Station/)).toBeTruthy();
    expect(journey()).toBeNull();
  });

  test('typing on the requesting screen keeps focus and selection across phases', () => {
    const refresh = requestRestart();
    render(<textarea aria-label="Message" defaultValue="Morning ferry" />);
    const field = screen.getByRole<HTMLTextAreaElement>('textbox', {
      name: 'Message',
    });
    field.focus();
    field.setSelectionRange(1, 5);
    serviceProgressState.data = stopping;
    refresh();
    expect(journey()).toBeNull();
    expect(document.activeElement).toBe(field);
    expect([field.selectionStart, field.selectionEnd]).toEqual([1, 5]);
    field.blur();
    serviceProgressState.data = { ...stopping, phase: 'restoring' };
    refresh();
    expect(journey()).toBeNull();
    expect(screen.getByText(/Restoring the Station home/)).toBeTruthy();
  });

  test.each(['closed', 'switched'] as const)(
    'a %s card cannot take focus again on a late update',
    (change) => {
      const refresh = requestRestart();
      serviceProgressState.data = stopping;
      refresh(
        change !== 'closed',
        change === 'switched' ? 'scope-b' : 'scope-a',
      );
      expect(journey()).toBeNull();
      refresh();
      expect(journey()).toBeNull();
    },
  );

  test('making the window short keeps later phases compact after it grows', () => {
    const refresh = requestRestart();
    serviceProgressState.data = stopping;
    refresh();
    expect(journey()).toBeTruthy();
    try {
      vi.stubGlobal('visualViewport', null);
      vi.stubGlobal('innerHeight', 420);
      fireEvent(window, new Event('resize'));
      expect(journey()).toBeNull();
    } finally {
      vi.unstubAllGlobals();
      fireEvent(window, new Event('resize'));
    }
    serviceProgressState.data = { ...stopping, phase: 'trial', attempts: 1 };
    refresh();
    expect(journey()).toBeNull();
    expect(screen.getByText(/Trying Station/)).toBeTruthy();
  });

  test.each(['poll', 'push'] as const)(
    'a rollback by %s ends the presentation despite an earlier stop in the other source',
    (source) => {
      const refresh = requestRestart();
      serverUpdateQuery.data = pushed(stopping);
      serviceProgressState.data = stopping;
      refresh();
      expect(journey()).toBeTruthy();
      const rollback = {
        state: 'rolled-back',
        requestId: stopping.requestId,
        fromVersion: stopping.fromVersion,
        targetVersion: STAGED,
        reason: 'prepared-timeout',
        finishedAt: '2026-10-19T10:01:00.000Z',
      } as const;
      if (source === 'poll') serviceProgressState.data = rollback;
      else serverUpdateQuery.data = pushed(rollback);
      refresh();
      expect(journey()).toBeNull();
      expect(screen.getByText(/was rolled back/)).toBeTruthy();
    },
  );

  test('a staged version asks before restarting, naming the turns it interrupts', () => {
    serverUpdateQuery.data = pushed({
      state: 'staged',
      requestId: 'r-1',
      version: STAGED,
      stagedAt: '2026-10-19T10:00:00.000Z',
    });
    runningTurnsQuery.data = {
      turns: [
        {
          sessionId: 's-1',
          conversationId: 'c-1',
          title: 'Fix the build',
          engine: 'codex',
          startedAt: null,
        },
      ],
      hiddenCount: 1,
    };
    runningTurnsQuery.isSuccess = true;
    renderWith(stagedService());
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Restart server',
      }),
    );
    // Nothing is requested by opening the confirmation.
    expect(serverUpdateActions).toEqual([]);
    expect(
      screen.getByText('These 2 agent turns will be interrupted:'),
    ).toBeTruthy();
    expect(screen.getByText('Fix the build (codex)')).toBeTruthy();
    expect(screen.getByText('1 turn you cannot see')).toBeTruthy();
    expect(screen.queryByText(/resume/i)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Later' }));
    expect(serverUpdateActions).toEqual([]);

    fireEvent.click(
      screen.getByRole('button', {
        name: 'Restart server',
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'When idle' }));
    expect(serverUpdateActions).toEqual([
      { action: 'apply-when-idle', version: STAGED },
    ]);

    fireEvent.click(
      screen.getByRole('button', {
        name: 'Restart server',
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Restart now' }));
    expect(serverUpdateActions.at(-1)).toEqual({
      action: 'apply',
      version: STAGED,
    });
  });

  test.each(['connection', 'version'] as const)(
    'a staged confirmation closes when its %s changes',
    (change) => {
      serverUpdateQuery.data = pushed({
        state: 'staged',
        requestId: 'r-1',
        version: STAGED,
        stagedAt: '2026-10-19T10:00:00.000Z',
      });
      const view = renderWith(stagedService());
      fireEvent.click(
        screen.getByRole('button', {
          name: 'Restart server',
        }),
      );
      expect(screen.getByRole('alertdialog')).toBeTruthy();
      const nextVersion = change === 'version' ? '0.8.0-preview.3' : STAGED;
      serverUpdateQuery.data = pushed({
        state: 'staged',
        requestId: 'r-2',
        version: nextVersion,
        stagedAt: '2026-10-19T10:01:00.000Z',
      });
      view.rerender(
        <CoreUpdateCheck
          apiBase="http://localhost:3141"
          context={makeContext({
            scopeKey: change === 'connection' ? 'scope-b' : 'scope-a',
          })}
        />,
      );
      expect(screen.queryByRole('alertdialog')).toBeNull();
      expect(serverUpdateActions).toEqual([]);
      fireEvent.click(
        screen.getByRole('button', {
          name: 'Restart server',
        }),
      );
      expect(screen.getByRole('alertdialog').textContent).toContain(
        nextVersion,
      );
    },
  );

  test('an update-when-idle intent says so and can be cancelled', () => {
    serverUpdateQuery.data = pushed(
      {
        state: 'staged',
        requestId: 'r-1',
        version: STAGED,
        stagedAt: '2026-10-19T10:00:00.000Z',
      },
      {
        applyWhenIdle: { version: STAGED, requestedAt: '2026-10-19T10:01:00Z' },
      },
    );
    renderWith(stagedService());
    expect(
      screen.getByText(
        `Restarts into ${STAGED} once no agent turn is running.`,
      ),
    ).toBeTruthy();
    fireEvent.click(
      screen.getByRole('button', { name: 'Cancel update when idle' }),
    );
    expect(serverUpdateActions).toEqual([{ action: 'cancel-apply-when-idle' }]);
  });

  test('once the offered release is staged, the header says ready to restart and Restart is the one primary action (review F11)', () => {
    serverUpdateQuery.data = pushed({
      state: 'staged',
      requestId: 'r-1',
      version: STAGED,
      stagedAt: '2026-10-19T10:00:00.000Z',
    });
    renderWith(stagedService());
    expect(badgeText()).toBe('Ready to restart');
    expect(versionLine()).toBe(`0.8.0-preview.1 → to ${STAGED}`);
    expect(primaryActions()).toEqual(['Restart server']);
    expect(screen.queryByText(/is downloaded and verified/)).toBeNull();
    expect(screen.queryByText(new RegExp(`${STAGED} is available`))).toBeNull();
  });

  test.each([
    [
      'the answering server is not the one this view correlated',
      { instanceId: 'other-instance' },
      {},
    ],
    ['the comparison is superseded', {}, { isCurrent: () => false }],
  ] as const)(
    'a staged release never reads as ready to restart when %s, since no Restart is offered',
    (_name, identity, contextOverrides) => {
      serverUpdateQuery.data = pushed({
        state: 'staged',
        requestId: 'r-1',
        version: STAGED,
        stagedAt: '2026-10-19T10:00:00.000Z',
      });
      queryState.data = stagedService({
        serverIdentity: { ...ANSWER_IDENTITY, ...identity },
      });
      queryState.error = null;
      render(
        <CoreUpdateCheck
          apiBase="http://localhost:3141"
          context={makeContext(contextOverrides)}
        />,
      );
      expect(
        screen.queryByRole('button', { name: 'Restart server' }),
      ).toBeNull();
      expect(badgeText()).not.toBe('Ready to restart');
      expect(screen.queryByText('Ready to restart')).toBeNull();
    },
  );

  test('a release newer than the staged one is offered for download again (review F7)', () => {
    serverUpdateQuery.data = pushed({
      state: 'staged',
      requestId: 'r-1',
      version: STAGED,
      stagedAt: '2026-10-19T10:00:00.000Z',
    });
    renderWith(stagedService({ latestVersion: '0.8.0-preview.3' }));
    // Restarting into the downloaded release leads; the newer download is
    // secondary, named by version because the header shows the staged one.
    expect(
      screen.getByRole('button', { name: 'Download 0.8.0-preview.3' }),
    ).toBeTruthy();
    expect(primaryActions()).toEqual(['Restart server']);
  });

  test('a server without stagedUpdates keeps the legacy update offer', () => {
    renderWith(stagedService({ stagedUpdates: undefined }));
    expect(screen.getByRole('button', { name: 'Update server' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Download/ })).toBeNull();
  });
});
