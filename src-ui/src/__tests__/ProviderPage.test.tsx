/**
 * @vitest-environment jsdom
 *
 * One saved provider's page when it needs attention: the notice names the
 * failure, what it stops and the fix; the replacement key is checked before it
 * is kept; the provider's own words stay folded under Technical detail.
 */

import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const state: {
  routePending: boolean;
  routeVariables: { connection: { id: string } } | undefined;
  operator: boolean;
  engines: unknown[];
  agents: unknown[];
  searchModelId: string | undefined;
  chunks: number;
  rollupRows: unknown[];
  coverage: 'partial' | 'offline' | 'stale' | 'unknown';
  rollupState: 'loading' | 'error' | 'success';
} = {
  routePending: false,
  routeVariables: undefined,
  operator: true,
  engines: [],
  agents: [],
  searchModelId: undefined,
  chunks: 0,
  rollupRows: [],
  coverage: 'partial',
  rollupState: 'success',
};

const usageRollup = vi.hoisted(() => vi.fn());
const rollupResult = () => ({
  data:
    state.rollupState === 'loading'
      ? undefined
      : { rows: state.rollupRows, coverage: [{ state: state.coverage }] },
  isLoading: state.rollupState === 'loading',
  isError: state.rollupState === 'error',
});
const checkAsync = vi.fn();
const saveAsync = vi.fn();
const testAsync = vi.fn();
const refetchModels = vi.fn();
const order: string[] = [];
const checkFormats = vi.fn();
const routeAsync = vi.fn();
const routeMutate = vi.fn();

vi.mock('@kontourai/station-sdk', async () => ({
  StationHttpError: (
    await vi.importActual<typeof import('@kontourai/station-sdk/client')>(
      '@kontourai/station-sdk/client',
    )
  ).StationHttpError,
  useEngineConnectionsQuery: () => ({ data: state.engines }),
  useAgentsQuery: () => ({ data: state.agents }),
  useGlobalKnowledgeStatusQuery: () => ({
    data: state.searchModelId
      ? {
          embedding: { id: state.searchModelId },
          stats: { totalChunks: state.chunks },
        }
      : undefined,
  }),
  useUsageRollupQuery: usageRollup,
  useCheckModelConnectionMutation: () => ({
    mutateAsync: checkAsync,
    isPending: false,
    reset: vi.fn(),
  }),
  useSaveModelConnectionMutation: () => ({
    mutateAsync: saveAsync,
    isPending: false,
    reset: vi.fn(),
  }),
  useTestModelConnectionMutation: () => ({
    mutateAsync: testAsync,
    isPending: false,
    reset: vi.fn(),
  }),
  useModelConnectionsQuery: () => ({ refetch: refetchModels }),
  useCheckProviderFormatsMutation: () => ({
    mutateAsync: checkFormats,
    isPending: false,
  }),
  usePluginVisibilityQuery: () => ({ isSuccess: state.operator }),
  ProviderFormatsUnsupportedError: class extends Error {},
  useSaveAgentConnectionMutation: () => ({
    mutate: routeMutate,
    mutateAsync: routeAsync,
    isPending: state.routePending,
    variables: state.routeVariables,
  }),
  ConnectionCheckUnsupportedError: class extends Error {},
  ConnectionModelSelectionError: class extends Error {
    modelOptions: unknown[] = [];
  },
}));

let authorityKey = 'test';

vi.mock('../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => {
    const captured = authorityKey;
    return {
      apiBase: 'http://station.test',
      authorityKey: captured,
      isCurrent: () => captured === authorityKey,
    };
  },
}));

vi.mock('../contexts/NavigationContext', () => {
  const navigation = () => ({ navigate: vi.fn() });
  return {
    useNavigation: (
      selector?: (state: ReturnType<typeof navigation>) => unknown,
    ) => (selector ? selector(navigation()) : navigation()),
    useNavigationActions: navigation,
  };
});

import { StationHttpError } from '@kontourai/station-sdk';
import { ProviderDetail } from '../views/providers/ProviderDetail';

const SECRET = 'sk-the-new-key-never-shown';
const RAW = 'Model catalog request failed with HTTP 401. {"code":"1000"}';

function provider(overrides: Record<string, unknown> = {}) {
  return {
    id: 'zai',
    kind: 'model',
    type: 'openai-compat',
    name: 'Z.AI Coding Plan',
    enabled: true,
    status: 'error',
    capabilities: ['llm'],
    config: {
      baseUrl: 'https://api.z.ai/api/coding/paas/v4',
      apiKeyConfigured: true,
      modelOptions: [{ id: 'glm-5.3', name: 'GLM 5.3' }],
    },
    prerequisites: [],
    lastCheckedAt: '2026-11-30T10:42:00.000Z',
    readinessEvidence: {
      evidenceVersion: 1,
      level: 'prerequisite-ready',
      observedAt: '2026-11-30T10:42:00.000Z',
      freshness: 'fresh',
      summary: 'The provider refused the key.',
      smoke: { status: 'not-tested', freshness: 'unknown', turnLimit: 1 },
      check: {
        status: 'failed',
        checkedAt: '2026-11-30T10:42:00.000Z',
        reason: RAW,
        source: 'explicit-test',
      },
    },
    ...overrides,
  };
}

function engine(overrides: Record<string, unknown> = {}) {
  return {
    id: 'claude',
    kind: 'agent',
    type: 'claude',
    name: 'Claude Code',
    enabled: true,
    status: 'ready',
    capabilities: [],
    config: { proxyConnectionId: 'zai' },
    prerequisites: [],
    ...overrides,
  };
}

function renderPage(
  saved: ReturnType<typeof provider> | undefined = provider(),
) {
  return render(page(saved));
}

function page(saved: ReturnType<typeof provider> | undefined) {
  return (
    <ProviderDetail
      provider={saved as never}
      loading={false}
      loadError={null}
      gone={false}
      onSettleDelete={vi.fn()}
      settlingDelete={false}
      onReload={vi.fn()}
      advanced={<p>settings form</p>}
      onRetryCheck={vi.fn()}
      retrying={false}
      retryError={null}
      onDelete={vi.fn()}
      deleting={false}
      deleteError={null}
    />
  );
}

function pasteKey() {
  fireEvent.change(screen.getByLabelText('New key'), {
    target: { value: SECRET },
  });
}

beforeEach(() => {
  authorityKey = 'test';
  refetchModels.mockReset();
  state.routePending = false;
  state.routeVariables = undefined;
  state.operator = true;
  state.engines = [];
  state.agents = [];
  state.searchModelId = undefined;
  state.chunks = 0;
  state.rollupRows = [];
  state.coverage = 'partial';
  state.rollupState = 'success';
  usageRollup.mockReset().mockImplementation(rollupResult);
  order.length = 0;
  checkAsync.mockReset();
  saveAsync.mockReset();
  testAsync.mockReset();
  checkFormats.mockReset();
  checkFormats.mockResolvedValue({ formats: {}, checkedAt: 'now' });
  routeMutate.mockReset();
  checkAsync.mockImplementation(async () => {
    order.push('check');
    return {
      status: 'passed',
      checkedAt: 'now',
      models: [],
      testMessage: 'not-sent',
    };
  });
  saveAsync.mockImplementation(async () => {
    order.push('save');
    // The save response: the record the Station holds, which has no key.
    return provider();
  });
  testAsync.mockImplementation(async () => {
    order.push('test');
    return { healthy: true };
  });
});

describe('a provider that needs attention', () => {
  test('the notice names the failure, what it stops and asks for the key right there', () => {
    state.engines = [engine()];
    renderPage();

    const notice = screen.getByRole('region', {
      name: 'Z.AI Coding Plan needs you',
    });
    expect(notice.textContent).toContain('Z.AI Coding Plan rejected the key');
    expect(notice.textContent).toContain(
      'Claude Code will fail until a new key works, and so will any chat that picks one of its models. Other providers keep working.',
    );
    // The page never claims nothing else is affected.
    expect(notice.textContent).not.toContain('Nothing else is affected');
    expect(notice.querySelector('input[type="password"]')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Save and check' })).toBeTruthy();
    // Each use that will fail says so: Station's chats and the engine.
    expect(screen.getAllByText('Will fail')).toHaveLength(2);
  });

  test('the provider’s own words and the status code are folded until asked for', () => {
    renderPage();

    const toggle = screen.getByRole('button', { name: /Technical detail/ });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.textContent).toContain('HTTP 401 from api.z.ai');
    // The plain notice never quotes the raw body.
    expect(screen.queryByText(/"code":"1000"/)).toBeNull();

    fireEvent.click(toggle);
    expect(screen.getByText(/"code":"1000"/)).toBeTruthy();
  });

  test('Station chats lead the uses of every provider, with no count it cannot back', () => {
    renderPage();

    expect(screen.getByText('Station chats')).toBeTruthy();
    expect(
      screen.getByText('Any chat or automation that picks one of its models'),
    ).toBeTruthy();
    expect(screen.queryByText('Nothing uses it yet')).toBeNull();
    expect(
      screen.getByRole('region', { name: 'Z.AI Coding Plan needs you' })
        .textContent,
    ).toContain(
      'Any chat that picks one of its models will fail until a new key works. Other providers keep working.',
    );
    // The check is red, so a use through it will fail.
    expect(screen.getAllByText('Will fail')).toHaveLength(1);
  });

  test('an unreachable provider names its fix and when the failure ends', () => {
    renderPage(
      provider({
        readinessEvidence: {
          ...provider().readinessEvidence,
          check: {
            status: 'unreachable',
            checkedAt: '2026-11-30T10:42:00.000Z',
            reason: 'getaddrinfo ENOTFOUND api.z.ai',
          },
        },
      }),
    );
    const text = screen.getByRole('region', {
      name: 'Z.AI Coding Plan needs you',
    }).textContent;
    expect(text).toContain('will fail until Station can reach it');
    expect(text).toContain(
      'Check that it is running and that its address is right, then choose Retry check.',
    );
  });

  test('an agent that picked one of its models and Knowledge search are named', () => {
    state.agents = [
      {
        slug: 'writer',
        name: 'Writer',
        execution: { modelConnectionId: 'zai', modelId: 'glm-5.3' },
      },
    ];
    state.searchModelId = 'zai';
    renderPage();

    expect(screen.getByText('Writer')).toBeTruthy();
    // The model is named the way the Models card names it.
    expect(screen.getByText('Picked GLM 5.3')).toBeTruthy();
    expect(screen.getByText('Knowledge search')).toBeTruthy();
    expect(screen.getByText('Searches your files with it')).toBeTruthy();
    expect(
      screen.getByRole('region', { name: 'Z.AI Coding Plan needs you' })
        .textContent,
    ).toContain('The agent Writer and Knowledge search will fail');
  });

  test('a provider that works has no notice and no key field', () => {
    renderPage(
      provider({
        status: 'ready',
        readinessEvidence: {
          ...provider().readinessEvidence,
          check: { status: 'passed', checkedAt: '2026-11-30T10:00:00.000Z' },
        },
      }),
    );

    expect(screen.queryByRole('region', { name: /needs you/ })).toBeNull();
    expect(screen.queryByLabelText('New key')).toBeNull();
    expect(
      screen.queryByRole('button', { name: /Technical detail/ }),
    ).toBeNull();
  });

  test('a provider Station cannot reach is not asked for a new key', () => {
    renderPage(
      provider({
        readinessEvidence: {
          ...provider().readinessEvidence,
          check: {
            status: 'unreachable',
            checkedAt: '2026-11-30T10:42:00.000Z',
            reason: 'getaddrinfo ENOTFOUND api.z.ai',
          },
        },
      }),
    );

    const notice = screen.getByRole('region', {
      name: 'Z.AI Coding Plan needs you',
    });
    expect(notice.textContent).toContain("Z.AI Coding Plan can't be reached");
    expect(screen.queryByLabelText('New key')).toBeNull();
  });

  test('a turned-off provider with no address raises nothing, and is not told to turn itself off', () => {
    renderPage(
      provider({
        enabled: false,
        status: 'disabled',
        config: { baseUrl: '' },
        readinessEvidence: undefined,
      }),
    );

    expect(screen.queryByRole('region', { name: /needs you/ })).toBeNull();
    expect(screen.queryByText(/turn the connection off/)).toBeNull();
  });
});

describe('replacing a rejected key', () => {
  test('the new key is checked before it is saved, then the check is recorded', async () => {
    renderPage();
    pasteKey();
    fireEvent.click(screen.getByRole('button', { name: 'Save and check' }));

    await waitFor(() => expect(order).toEqual(['check', 'save', 'test']));
    expect(checkAsync.mock.calls[0][0].connection).toMatchObject({
      id: 'zai',
      config: { apiKey: SECRET },
    });
    // The marker for a key the record holds is not sent back as a value.
    expect(checkAsync.mock.calls[0][0].connection.config).not.toHaveProperty(
      'apiKeyConfigured',
    );
    expect(saveAsync.mock.calls[0][0]).toMatchObject({
      isNew: false,
      connection: { id: 'zai', config: { apiKey: SECRET } },
    });
    await waitFor(() =>
      expect((screen.getByLabelText('New key') as HTMLInputElement).value).toBe(
        '',
      ),
    );
  });

  test('a key the provider refuses is never saved, and the page says so without echoing it', async () => {
    checkAsync.mockImplementation(async () => {
      order.push('check');
      return {
        status: 'failed',
        checkedAt: 'now',
        models: [],
        testMessage: 'not-sent',
        reason: 'The provider did not accept the key.',
      };
    });
    renderPage();
    pasteKey();
    fireEvent.click(screen.getByRole('button', { name: 'Save and check' }));

    const refusal = await screen.findByText(
      /Z\.AI Coding Plan didn't pass the check\. The provider did not accept the key\. .*Nothing was saved\./,
    );
    expect(refusal.textContent).not.toContain('It said');
    expect(refusal.textContent).not.toContain('.".');
    // The refusal sits inside the key's own field, not beside it, is announced
    // as an alert, and is the field's accessible description. The field is
    // drawn invalid with the kit's class, so its border is red.
    expect(refusal.closest('.k-field, [class*="field"]')).toBeTruthy();
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toMatch(/didn't pass the check/);
    const field = screen.getByLabelText('New key');
    expect(field.getAttribute('aria-describedby')).toBe(alert.id);
    expect(field.classList.contains('control--invalid')).toBe(true);
    await waitFor(() => expect(document.activeElement).toBe(field));
    expect(order).toEqual(['check']);
    expect(saveAsync).not.toHaveBeenCalled();
    expect(testAsync).not.toHaveBeenCalled();
    expect(document.body.textContent).not.toContain(SECRET);
  });

  test('a provider that cannot be reached is not mistaken for a refused key', async () => {
    checkAsync.mockResolvedValue({
      status: 'unreachable',
      checkedAt: 'now',
      models: [],
      testMessage: 'not-sent',
    });
    renderPage();
    pasteKey();
    fireEvent.click(screen.getByRole('button', { name: 'Save and check' }));

    expect(
      await screen.findByText(
        /Station could not reach https:\/\/api\.z\.ai\/api\/coding\/paas\/v4, so it could not check the key\. Nothing was saved\./,
      ),
    ).toBeTruthy();
    expect(saveAsync).not.toHaveBeenCalled();
    // The attempt is over, so no key is left in the field for a retry.
    expect((screen.getByLabelText('New key') as HTMLInputElement).value).toBe(
      '',
    );
  });

  test('a check that failed to run leaves no key in the field either', async () => {
    checkAsync.mockRejectedValue(new Error('request failed'));
    renderPage();
    pasteKey();
    fireEvent.click(screen.getByRole('button', { name: 'Save and check' }));

    await screen.findByText(/Nothing was saved\./);
    expect((screen.getByLabelText('New key') as HTMLInputElement).value).toBe(
      '',
    );
    expect(document.body.textContent).not.toContain(SECRET);
  });

  test('Save and check stays off until a key is pasted', () => {
    renderPage();
    expect(
      (
        screen.getByRole('button', {
          name: 'Save and check',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
  });
});

describe('a proxy and a local provider', () => {
  const proxy = () =>
    provider({
      id: 'cliproxy',
      name: 'CLIProxy',
      status: 'ready',
      config: { baseUrl: 'http://localhost:8317', apiKeyConfigured: true },
      readinessEvidence: {
        ...provider().readinessEvidence,
        check: { status: 'passed', checkedAt: '2026-11-30T10:00:00.000Z' },
      },
    });

  test('a proxy says what is left is not visible, and what it sent, without a meter', () => {
    state.engines = [engine({ config: { proxyConnectionId: 'cliproxy' } })];
    state.rollupRows = [
      {
        modelConnectionId: 'cliproxy',
        inputTokens: 1_200_000,
        outputTokens: 600_000,
        pricingStatus: 'unpriced',
      },
    ];
    renderPage(proxy());

    expect(screen.getByRole('heading', { name: "What's left" })).toBeTruthy();
    expect(screen.getByText('Not visible to Station')).toBeTruthy();
    expect(screen.getByText('Last 7 days')).toBeTruthy();
    expect(screen.getByText('1.8M tokens')).toBeTruthy();
    expect(screen.getByText('Not reported')).toBeTruthy();
    expect(usageRollup).toHaveBeenCalledWith(
      {
        days: 7,
        localOnly: true,
        modelConnectionId: 'cliproxy',
        groupBy: 'modelConnection',
      },
      {
        requireRequestScope: true,
        requestScope: expect.objectContaining({
          apiBase: 'http://station.test',
          authorityKey: 'test',
        }),
      },
    );
    expect(screen.queryByRole('meter')).toBeNull();
  });

  test('a proxy keeps measured zero and each reported currency, excluding estimates', () => {
    state.engines = [engine({ config: { proxyConnectionId: 'cliproxy' } })];
    state.rollupRows = [
      {
        modelConnectionId: 'cliproxy',
        inputTokens: 0,
        reportedCostBuckets: [
          { amount: 0.0012, currency: 'USD' },
          { amount: 2, currency: 'EUR' },
        ],
        estimatedCost: { amount: 99, currency: 'USD' },
      },
    ];
    renderPage(proxy());
    expect(screen.getByText('Usage coverage is incomplete.')).toBeTruthy();
    expect(screen.getByText('0 tokens')).toBeTruthy();
    expect(screen.getByText('Reported cost')).toBeTruthy();
    expect(screen.getByText('$0.0012 · 2.0000 EUR')).toBeTruthy();
  });

  test.each([
    ['loading', 'cliproxy', '…'],
    ['error', 'cliproxy', 'Not available'],
    ['success', 'another-provider', 'Not available'],
  ] as const)(
    'a %s read for %s cannot show stale or unrelated totals',
    (status, modelConnectionId, expected) => {
      state.engines = [engine({ config: { proxyConnectionId: 'cliproxy' } })];
      state.rollupState = status;
      state.rollupRows = [
        {
          modelConnectionId,
          inputTokens: 99,
          reportedCost: { amount: 1, currency: 'USD' },
        },
      ];
      renderPage(proxy());
      expect(screen.getAllByText(expected)).toHaveLength(2);
    },
  );

  test.each(['offline', 'stale'] as const)(
    'a successful read with %s coverage cannot show a cached price',
    (coverage) => {
      state.engines = [engine({ config: { proxyConnectionId: 'cliproxy' } })];
      state.coverage = coverage;
      state.rollupRows = [
        {
          modelConnectionId: 'cliproxy',
          inputTokens: 1,
          reportedCost: { amount: 2, currency: 'USD' },
        },
      ];
      renderPage(proxy());
      expect(screen.getAllByText('Not available')).toHaveLength(2);
    },
  );

  test('partial coverage preserves a reported zero cost', () => {
    state.engines = [engine({ config: { proxyConnectionId: 'cliproxy' } })];
    state.rollupRows = [
      {
        modelConnectionId: 'cliproxy',
        reportedCost: { amount: 0, currency: 'USD' },
      },
    ];
    renderPage(proxy());
    expect(screen.getByText('Usage coverage is incomplete.')).toBeTruthy();
    expect(screen.getByText('$0.0000')).toBeTruthy();
    expect(screen.getByText('Not reported')).toBeTruthy();
  });

  test('missing token counts and an estimate alone leave both measurements unreported', () => {
    state.engines = [engine({ config: { proxyConnectionId: 'cliproxy' } })];
    state.rollupRows = [
      {
        modelConnectionId: 'cliproxy',
        estimatedCost: { amount: 1, currency: 'USD' },
      },
    ];
    renderPage(proxy());
    expect(screen.getAllByText('Not reported')).toHaveLength(2);
  });

  test('a local provider lists each model with its use and size, and costs nothing', () => {
    state.agents = [
      {
        slug: 'coder',
        name: 'Coder',
        execution: { modelConnectionId: 'ollama', modelId: 'qwen3:30b' },
      },
    ];
    state.coverage = 'unknown';
    state.searchModelId = 'ollama';
    state.chunks = 4210;
    renderPage(
      provider({
        id: 'ollama',
        type: 'ollama',
        name: 'Local Ollama',
        status: 'ready',
        config: {
          baseUrl: 'http://localhost:11434',
          modelOptions: [
            { id: 'qwen3:30b', name: 'Qwen 3 30B', sizeBytes: 18_556_700_000 },
            { id: 'llama3.2', name: 'Llama 3.2' },
          ],
        },
        readinessEvidence: {
          ...provider().readinessEvidence,
          check: { status: 'passed', checkedAt: '2026-11-30T10:00:00.000Z' },
        },
      }),
    );

    // No kind word: Station does not read it, so no model claims one.
    expect(screen.getByText('Used by Coder · 18.6 GB')).toBeTruthy();
    expect(screen.queryByText(/Chat ·/)).toBeNull();
    // A model nothing picked says so, and has no size when none was reported.
    expect(screen.getByText('Not used yet')).toBeTruthy();
    expect(screen.getByText('Free · runs locally')).toBeTruthy();
    expect(screen.getByText('Not reported')).toBeTruthy();
    expect(usageRollup).toHaveBeenCalledWith(
      expect.objectContaining({ modelConnectionId: 'ollama', localOnly: true }),
      expect.anything(),
    );
    expect(screen.getByText('4,210 pieces')).toBeTruthy();
    expect(screen.queryByRole('meter')).toBeNull();
  });

  test('a key provider that is not a proxy has no usage or limits section', () => {
    renderPage(
      provider({
        status: 'ready',
        readinessEvidence: {
          ...provider().readinessEvidence,
          check: { status: 'passed', checkedAt: '2026-11-30T10:00:00.000Z' },
        },
      }),
    );
    expect(screen.queryByText("What's left")).toBeNull();
    expect(screen.queryByText('Last 7 days')).toBeNull();
    expect(screen.queryByRole('meter')).toBeNull();
  });
});

describe('the key fix keeps its promises', () => {
  const press = () =>
    fireEvent.click(screen.getByRole('button', { name: 'Save and check' }));

  test('the key is gone from the field once the provider has refused it', async () => {
    checkAsync.mockResolvedValue({
      status: 'failed',
      checkedAt: 'now',
      models: [],
      testMessage: 'not-sent',
    });
    renderPage();
    pasteKey();
    press();
    await screen.findByText(/refused the key/);
    expect((screen.getByLabelText('New key') as HTMLInputElement).value).toBe(
      '',
    );
  });

  test('leaving the page while the check runs aborts it, and a late pass saves nothing', async () => {
    let finish: (value: unknown) => void = () => undefined;
    checkAsync.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const view = renderPage();
    pasteKey();
    press();
    await waitFor(() => expect(checkAsync).toHaveBeenCalled());
    const { signal } = checkAsync.mock.calls[0][0] as { signal: AbortSignal };
    expect(signal.aborted).toBe(false);

    view.unmount();
    expect(signal.aborted).toBe(true);
    finish({
      status: 'passed',
      checkedAt: 'now',
      models: [],
      testMessage: 'not-sent',
    });
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(saveAsync).not.toHaveBeenCalled();
    expect(testAsync).not.toHaveBeenCalled();
  });

  test('a late pass after the window is pointed at another Station saves nothing', async () => {
    let finish: (value: unknown) => void = () => undefined;
    checkAsync.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const view = renderPage();
    pasteKey();
    press();
    await waitFor(() => expect(checkAsync).toHaveBeenCalled());

    authorityKey = 'another-station';
    view.rerender(
      <ProviderDetail
        provider={provider() as never}
        loading={false}
        loadError={null}
        gone={false}
        onSettleDelete={vi.fn()}
        settlingDelete={false}
        onReload={vi.fn()}
        advanced={<p>settings form</p>}
        onRetryCheck={vi.fn()}
        retrying={false}
        retryError={null}
        onDelete={vi.fn()}
        deleting={false}
        deleteError={null}
      />,
    );
    finish({
      status: 'passed',
      checkedAt: 'now',
      models: [],
      testMessage: 'not-sent',
    });
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(saveAsync).not.toHaveBeenCalled();
  });

  test('a repeat check that fails after the save is not shown as a kept key', async () => {
    testAsync.mockResolvedValue({ healthy: false, reason: 'HTTP 503' });
    renderPage();
    pasteKey();
    press();

    expect(
      await screen.findByText(/saved, but Station could not confirm it/),
    ).toBeTruthy();
    expect(screen.queryByText('The new key works')).toBeNull();
  });

  test('a repeat check that throws is not shown as a kept key either', async () => {
    testAsync.mockRejectedValue(new Error('HTTP 503'));
    renderPage();
    pasteKey();
    press();

    expect(
      await screen.findByText(/saved, but Station could not confirm it/),
    ).toBeTruthy();
    expect(screen.queryByText('The new key works')).toBeNull();
  });

  test('a save whose answer is lost does not claim that nothing was saved', async () => {
    saveAsync.mockRejectedValue(new TypeError('network lost'));
    renderPage();
    pasteKey();
    press();

    const note = await screen.findByText(
      /could not confirm whether the new key/,
    );
    expect(note.textContent).not.toContain('Nothing was saved');
    expect(testAsync).not.toHaveBeenCalled();
  });

  test('a key the Station refused before writing quotes its reason, says the old key is still in use, and does not send the person to Retry check', async () => {
    saveAsync.mockRejectedValue(
      new StationHttpError(400, 'Name is required', { persisted: false }),
    );
    renderPage();
    pasteKey();
    press();

    const note = await screen.findByText(
      `Station didn't save the new key. It said: "Name is required". The previous key is still in use.`,
    );
    expect(note.textContent).not.toMatch(/Retry check|could not confirm/i);
    expect(testAsync).not.toHaveBeenCalled();
  });

  test('a 400 that does not say it wrote nothing stays unconfirmed', async () => {
    saveAsync.mockRejectedValue(
      new StationHttpError(400, 'Failed to reload connection after save.'),
    );
    renderPage();
    pasteKey();
    press();

    const note = await screen.findByText(
      /could not confirm whether the new key was saved/,
    );
    expect(note.textContent).not.toContain('previous key is still in use');
  });

  test('a key that was kept and checked again is confirmed where the notice was', async () => {
    const view = renderPage();
    pasteKey();
    press();
    await waitFor(() => expect(testAsync).toHaveBeenCalled());

    // The save lands: the page now reads Ready and the notice goes.
    view.rerender(
      <ProviderDetail
        provider={
          provider({
            status: 'ready',
            readinessEvidence: {
              ...provider().readinessEvidence,
              check: {
                status: 'passed',
                checkedAt: '2026-11-30T11:00:00.000Z',
              },
            },
          }) as never
        }
        loading={false}
        loadError={null}
        gone={false}
        onSettleDelete={vi.fn()}
        settlingDelete={false}
        onReload={vi.fn()}
        advanced={<p>settings form</p>}
        onRetryCheck={vi.fn()}
        retrying={false}
        retryError={null}
        onDelete={vi.fn()}
        deleting={false}
        deleteError={null}
      />,
    );

    const kept = await screen.findByRole('alert', { name: 'Key saved' });
    expect(kept.textContent).toContain('The new key works');
    expect(kept.textContent).toContain('Station checked it and saved it at');
    expect(screen.queryByRole('region', { name: /needs you/ })).toBeNull();
  });
});

describe('Replace', () => {
  const working = () =>
    provider({
      status: 'ready',
      readinessEvidence: {
        ...provider().readinessEvidence,
        check: { status: 'passed', checkedAt: '2026-11-30T10:00:00.000Z' },
      },
    });

  test('opens the checked key form and never the settings form that keeps a key unchecked', () => {
    renderPage(working());

    fireEvent.click(screen.getByRole('button', { name: 'Replace' }));

    expect(screen.getByLabelText('New key')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Save and check' })).toBeTruthy();
    expect(screen.queryByText('settings form')).toBeNull();
  });

  test('with the notice asking for a key, moves to that field instead of opening another', () => {
    renderPage();

    fireEvent.click(screen.getByRole('button', { name: 'Replace' }));

    expect(screen.getAllByLabelText('New key')).toHaveLength(1);
    expect(document.activeElement).toBe(screen.getByLabelText('New key'));
    expect(screen.queryByText('settings form')).toBeNull();
  });
});

describe('the page header and the disclosures', () => {
  test('the title is the shared provider heading, with the pill on its line', () => {
    const { container } = renderPage();
    // The heading is published to the Customize frame; here the page body must
    // not carry a second copy of it.
    expect(container.querySelector('.customize-detail-title')).toBeNull();
  });

  test('Advanced is the last thing in the main column, after Technical detail', () => {
    const { container } = renderPage();
    const main = container.querySelector('.page-columns__main');
    const kids = Array.from(main?.children ?? []);
    const last = kids.at(-1);
    expect(last?.className).toContain('page-disclosure');
    expect(last?.querySelector('.disclosure-toggle')?.textContent).toBe(
      'Advanced',
    );
    expect(
      container.querySelector('.page-columns__aside .page-disclosure'),
    ).toBeNull();
    expect(kids.at(-2)?.className).toContain('provider-page__technical');
  });
});

describe('a proxy page: the engines that can use it (customize-04)', () => {
  const formats = (answers: Record<string, string>) => ({
    'openai-chat': 'answers',
    'openai-responses': 'does-not-answer',
    'anthropic-messages': 'answers',
    ...answers,
  });
  const proxy = (found?: Record<string, string>, extra = {}) =>
    provider({
      id: 'cliproxy',
      name: 'CLIProxy',
      status: 'ready',
      config: {
        baseUrl: 'http://localhost:8317',
        apiKeyConfigured: true,
        isProxy: true,
      },
      readinessEvidence: {
        ...provider().readinessEvidence,
        check: {
          status: 'passed',
          checkedAt: '2026-11-30T10:00:00.000Z',
          ...(found
            ? { formats: found, formatsCheckedAt: '2026-11-30T10:31:00.000Z' }
            : {}),
        },
      },
      ...extra,
    });
  const row = (name: string) =>
    within(screen.getByRole('region', { name: 'Engines that can use it' }))
      .getByText(name, { selector: '.page-row__label *, .page-row__label' })
      .closest('.page-row') as HTMLElement;
  const codex = () =>
    engine({ id: 'codex', type: 'codex', name: 'Codex', config: {} });
  const claude = () => engine({ config: {} });

  test('1: each engine shows the format it needs, and its pill says whether this proxy answers it', () => {
    state.engines = [claude(), codex()];
    renderPage(proxy(formats({})));

    expect(
      screen.getByRole('region', { name: 'Engines that can use it' }),
    ).toBeTruthy();
    expect(row('Station').textContent).toContain('Needs OpenAI format');
    expect(within(row('Station')).getByText('Format supported')).toBeTruthy();
    const claudeRow = row('Claude Code');
    expect(within(claudeRow).getByText('Format supported')).toBeTruthy();
    expect(claudeRow.textContent).toMatch(/Needs Anthropic format · checked/);
    const codexRow = row('Codex');
    expect(within(codexRow).getByText("Doesn't answer")).toBeTruthy();
    expect(codexRow.textContent).toContain(
      "Needs OpenAI Responses format. Station doesn't translate between formats.",
    );
  });

  test.each([
    ['answers', 'Format supported'],
    ['does-not-answer', "Doesn't answer"],
    ['unknown', "Couldn't confirm"],
  ])('D2: an answer of %s is the pill %s', (answer, pill) => {
    state.engines = [claude()];
    renderPage(proxy(formats({ 'anthropic-messages': answer })));
    expect(within(row('Claude Code')).getByText(pill)).toBeTruthy();
  });

  test('D2: a proxy never asked says Not checked yet, and the operator is offered Check', () => {
    state.engines = [claude()];
    renderPage(proxy(undefined));
    expect(
      within(row('Claude Code')).getByText('Not checked yet'),
    ).toBeTruthy();
    // Nothing is asked on its own.
    expect(checkFormats).not.toHaveBeenCalled();
    expect(
      within(row('Station')).getByRole('button', { name: 'Check' }),
    ).toBeTruthy();
  });

  test('D2: pressing Check asks that proxy once, and the button, not a new sentence, shows the wait', async () => {
    state.engines = [claude()];
    let release: (value: unknown) => void = () => {};
    checkFormats.mockReturnValue(new Promise((resolve) => (release = resolve)));
    renderPage(proxy(undefined));

    fireEvent.click(
      within(row('Station')).getByRole('button', { name: 'Check' }),
    );

    expect(checkFormats).toHaveBeenCalledTimes(1);
    expect(checkFormats).toHaveBeenCalledWith('cliproxy');
    await waitFor(() =>
      expect(
        within(row('Station')).getByRole('button', { name: 'Check' }),
      ).toHaveProperty('disabled', true),
    );
    // The pill keeps saying what is true until there is an answer.
    expect(
      within(row('Claude Code')).getByText('Not checked yet'),
    ).toBeTruthy();
    release({ formats: {}, checkedAt: 'now' });
    await waitFor(() =>
      expect(
        within(row('Station')).getByRole('button', { name: 'Check' }),
      ).toHaveProperty('disabled', false),
    );
  });

  test('D2: a device that may not ask sees Not checked yet and no Check', () => {
    state.engines = [claude()];
    state.operator = false;
    renderPage(proxy(undefined));
    expect(
      within(row('Claude Code')).getByText('Not checked yet'),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Check' })).toBeNull();
    expect(checkFormats).not.toHaveBeenCalled();
  });

  test('D2: a stored answer is read as it is, to everyone, and never asked again on its own', () => {
    state.engines = [claude()];
    state.operator = false;
    renderPage(proxy(formats({})));
    expect(
      within(row('Claude Code')).getByText('Format supported'),
    ).toBeTruthy();
    expect(
      screen.queryByRole('button', { name: 'Route Claude Code here' }),
    ).toBeNull();
    expect(checkFormats).not.toHaveBeenCalled();
  });

  test('Sol 6: a host that cannot check formats says to update Station, and the page still reads the rest', async () => {
    state.engines = [claude()];
    const { ProviderFormatsUnsupportedError } = await import(
      '@kontourai/station-sdk'
    );
    checkFormats.mockRejectedValue(new ProviderFormatsUnsupportedError());
    renderPage(proxy(undefined));

    fireEvent.click(
      within(row('Station')).getByRole('button', { name: 'Check' }),
    );

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe(
      "This Station can't check formats. Update Station to check them.",
    );
    expect(within(row('Claude Code')).getByText("Couldn't check")).toBeTruthy();
  });

  test('2: Route Claude Code here is offered only once the proxy answers its format', () => {
    state.engines = [claude(), codex()];
    const { unmount } = renderPage(proxy(formats({})));
    expect(
      screen.getByRole('button', { name: 'Route Claude Code here' }),
    ).toBeTruthy();
    // Codex's format is not answered, so Codex is not offered a route.
    expect(
      screen.queryByRole('button', { name: 'Route Codex here' }),
    ).toBeNull();
    unmount();

    renderPage(proxy(formats({ 'anthropic-messages': 'does-not-answer' })));
    expect(
      screen.queryByRole('button', { name: 'Route Claude Code here' }),
    ).toBeNull();
  });

  test.each([
    ['not asked yet', undefined],
    ['asked and could not tell', formats({ 'anthropic-messages': 'unknown' })],
  ])('2: no route is offered while the format is %s', (_label, found) => {
    state.engines = [claude()];
    renderPage(proxy(found));
    expect(
      screen.queryByRole('button', { name: /^Route .* here$/ }),
    ).toBeNull();
  });

  test('D3: Route Claude Code here asks first, with the every-chat warning, and saves nothing until it is confirmed', () => {
    state.engines = [claude()];
    renderPage(proxy(formats({})));
    fireEvent.click(
      screen.getByRole('button', { name: 'Route Claude Code here' }),
    );

    expect(routeMutate).not.toHaveBeenCalled();
    const dialog = screen.getByRole('dialog');
    expect(dialog.textContent).toContain('Route Claude Code through CLIProxy?');
    expect(dialog.textContent).toContain(
      'This affects every Claude Code chat on this Station, including ones already open.',
    );

    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Route Claude Code here' }),
    );
    expect(routeMutate).toHaveBeenCalledTimes(1);
    const [input] = routeMutate.mock.calls[0] ?? [];
    expect(input.connection.config.proxyConnectionId).toBe('cliproxy');
    expect(input.isNew).toBe(false);
  });

  test('an engine that is turned off, or an address that is, is not offered a route and says which', () => {
    state.engines = [engine({ enabled: false })];
    const { unmount } = renderPage(proxy(formats({})));
    expect(row('Claude Code').textContent).toContain(
      'Claude Code is turned off. Turn it on before it can use CLIProxy.',
    );
    expect(
      within(row('Claude Code')).getByRole('link', {
        name: 'Open Claude Code',
      }),
    ).toBeTruthy();
    unmount();

    state.engines = [claude()];
    renderPage({ ...proxy(formats({})), enabled: false });
    expect(row('Claude Code').textContent).toContain(
      'CLIProxy is turned off. Turn it on before Claude Code can use it.',
    );
    // This is the page where that is done.
    expect(within(row('Claude Code')).queryByRole('link')).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Route Claude Code here' }),
    ).toBeNull();
  });

  test('a proxy confirmation cannot route another account’s chats', () => {
    state.engines = [claude()];
    renderPage(proxy(formats({})));
    fireEvent.click(
      screen.getByRole('button', { name: 'Route Claude Code here' }),
    );
    const dialog = screen.getByRole('dialog');
    authorityKey = 'replacement';
    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Route Claude Code here' }),
    );
    expect(routeMutate).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  test('the question closes unanswered when the engine is turned off under it', () => {
    state.engines = [claude()];
    const { rerender } = renderPage(proxy(formats({})));
    fireEvent.click(
      screen.getByRole('button', { name: 'Route Claude Code here' }),
    );
    expect(screen.getByRole('dialog')).toBeTruthy();
    state.engines = [engine({ config: {}, enabled: false })];
    rerender(page(proxy(formats({}))));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(routeMutate).not.toHaveBeenCalled();
  });

  test('D3: cancelling the question saves nothing', () => {
    state.engines = [claude()];
    renderPage(proxy(formats({})));
    fireEvent.click(
      screen.getByRole('button', { name: 'Route Claude Code here' }),
    );
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', {
        name: 'Cancel',
      }),
    );

    expect(routeMutate).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  test('D2: a refusal is the row’s error, in the field-error ink, as the Station gave it', async () => {
    state.engines = [claude()];
    renderPage(proxy(formats({})));
    fireEvent.click(
      screen.getByRole('button', { name: 'Route Claude Code here' }),
    );
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', {
        name: 'Route Claude Code here',
      }),
    );
    const [, callbacks] = routeMutate.mock.calls[0] ?? [];
    callbacks.onError(
      Object.assign(new Error('x'), { code: 'engine_proxy_format_unanswered' }),
    );

    const refusal = await screen.findByText(
      /That proxy does not answer Anthropic format, which Claude Code needs\. Nothing changed\./,
    );
    expect(refusal.getAttribute('role')).toBe('alert');
    expect(refusal.classList.contains('field__error')).toBe(true);
  });

  test('D2: routing one engine shows only that engine’s button as busy', () => {
    state.engines = [claude(), codex()];
    state.routePending = true;
    state.routeVariables = { connection: { id: 'claude' } };
    renderPage(proxy(formats({ 'openai-responses': 'answers' })));

    const busy = (name: string) =>
      (
        within(row(name)).getByRole('button', {
          name: `Route ${name} here`,
        }) as HTMLButtonElement
      ).getAttribute('aria-busy');
    expect(busy('Claude Code')).toBe('true');
    expect(busy('Codex')).not.toBe('true');
  });

  test('an engine already on this proxy says so, and links to its own page instead of a second route', () => {
    state.engines = [
      engine({ config: { proxyConnectionId: 'cliproxy' } }),
      codex(),
    ];
    renderPage(proxy(formats({})));

    const inUse = row('Claude Code');
    expect(within(inUse).getByText('In use')).toBeTruthy();
    expect(
      within(inUse).queryByRole('button', { name: /Route Claude Code here/ }),
    ).toBeNull();
    expect(
      within(inUse).getByRole('link', { name: 'Change' }).getAttribute('href'),
    ).toContain('/customize/engines/claude');
  });

  test('R2: Claude Code wears the same brand mark in "Engines that can use it" as in "What uses it", and Codex too', () => {
    state.engines = [
      engine({ config: { proxyConnectionId: 'cliproxy' } }),
      engine({
        id: 'codex',
        type: 'codex',
        name: 'Codex',
        config: { proxyConnectionId: 'cliproxy' },
      }),
    ];
    renderPage(proxy(formats({})));

    const mark = (region: string, name: string) =>
      within(screen.getByRole('region', { name }))
        .getByText(region, {
          selector: '.page-row__label *, .page-row__label',
        })
        .closest('.page-row')
        ?.querySelector('.brand-icon');
    for (const [name, brand] of [
      ['Claude Code', 'claude'],
      ['Codex', 'codex'],
    ] as const) {
      const offered = mark(name, 'Engines that can use it');
      const used = mark(name, 'What uses it');
      expect(used?.getAttribute('data-brand-key')).toBe(brand);
      expect(offered?.getAttribute('data-brand-key')).toBe(brand);
      // Never the initials tile drawn for an engine Station cannot name.
      expect(offered?.className).not.toContain('identicon');
    }
  });

  test('3: OpenCode says Station cannot route it', () => {
    renderPage(proxy(formats({})));
    expect(row('OpenCode').textContent).toContain(
      'OpenCode manages its providers. Ask its administrator to make changes there.',
    );
    expect(within(row('OpenCode')).getByText('Not offered')).toBeTruthy();
  });

  test('a proxy with no key says engines can only be routed through one that has a key', () => {
    state.engines = [claude()];
    renderPage(
      proxy(formats({}), {
        config: { baseUrl: 'http://localhost:8317', isProxy: true },
      }),
    );
    expect(
      screen.getByText(
        'Engines can only be routed through a proxy that has a key.',
      ),
    ).toBeTruthy();
    expect(
      screen.queryByRole('button', { name: 'Route Claude Code here' }),
    ).toBeNull();
  });

  test('D1: a custom endpoint, saved without the proxy marker, gets the same engine rows', () => {
    state.engines = [claude()];
    renderPage(
      proxy(formats({}), {
        config: {
          baseUrl: 'http://localhost:8317',
          apiKeyConfigured: true,
          apiFormat: 'detect',
        },
      }),
    );
    expect(
      screen.getByRole('region', { name: 'Engines that can use it' }),
    ).toBeTruthy();
    expect(
      within(row('Claude Code')).getByRole('button', {
        name: 'Route Claude Code here',
      }),
    ).toBeTruthy();
  });

  test('D1: a service preset has no engine rows', () => {
    state.engines = [claude()];
    renderPage(provider());
    expect(
      screen.queryByRole('region', { name: 'Engines that can use it' }),
    ).toBeNull();
  });
});
