/**
 * @vitest-environment jsdom
 *
 * One saved provider's page when it needs attention: the notice names the
 * failure, what it stops and the fix; the replacement key is checked before it
 * is kept; the provider's own words stay folded under Technical detail.
 */

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const state: {
  engines: unknown[];
  agents: unknown[];
  searchModelId: string | undefined;
  chunks: number;
  rollupRows: unknown[];
} = {
  engines: [],
  agents: [],
  searchModelId: undefined,
  chunks: 0,
  rollupRows: [],
};

const checkAsync = vi.fn();
const saveAsync = vi.fn();
const testAsync = vi.fn();
const order: string[] = [];

vi.mock('@kontourai/station-sdk', () => ({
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
  useUsageRollupQuery: () => ({
    data: { rows: state.rollupRows },
    isLoading: false,
    isError: false,
  }),
  useCheckModelConnectionMutation: () => ({
    mutateAsync: checkAsync,
    isPending: false,
  }),
  useSaveModelConnectionMutation: () => ({
    mutateAsync: saveAsync,
    isPending: false,
  }),
  useTestModelConnectionMutation: () => ({
    mutateAsync: testAsync,
    isPending: false,
  }),
}));

vi.mock('../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => ({
    apiBase: 'http://station.test',
    authorityKey: 'test',
  }),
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
  return render(
    <ProviderDetail
      provider={saved as never}
      loading={false}
      loadError={null}
      onReload={vi.fn()}
      advanced={<p>settings form</p>}
      onRetryCheck={vi.fn()}
      retrying={false}
      retryError={null}
      onDelete={vi.fn()}
      deleting={false}
    />,
  );
}

function pasteKey() {
  fireEvent.change(screen.getByLabelText('New key'), {
    target: { value: SECRET },
  });
}

beforeEach(() => {
  state.engines = [];
  state.agents = [];
  state.searchModelId = undefined;
  state.chunks = 0;
  state.rollupRows = [];
  order.length = 0;
  checkAsync.mockReset();
  saveAsync.mockReset();
  testAsync.mockReset();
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
      'Claude Code will fail until it works',
    );
    expect(notice.querySelector('input[type="password"]')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Save and check' })).toBeTruthy();
    // Each use that will fail says so.
    expect(screen.getByText('Will fail')).toBeTruthy();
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

  test('a provider nothing uses says so, and promises no impact it cannot back', () => {
    renderPage();

    expect(screen.getByText('Nothing uses it yet')).toBeTruthy();
    expect(
      screen.getByRole('region', { name: 'Z.AI Coding Plan needs you' })
        .textContent,
    ).toContain('Nothing uses it yet, so nothing else is affected.');
    expect(screen.queryByText('Will fail')).toBeNull();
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
    expect(screen.getByText('Picked glm-5.3')).toBeTruthy();
    expect(screen.getByText('Knowledge search')).toBeTruthy();
    expect(
      screen.getByRole('region', { name: 'Z.AI Coding Plan needs you' })
        .textContent,
    ).toContain('the agent Writer and Knowledge search will fail');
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
    expect(checkAsync.mock.calls[0][0]).toMatchObject({
      id: 'zai',
      config: { apiKey: SECRET },
    });
    // The marker for a key the record holds is not sent back as a value.
    expect(checkAsync.mock.calls[0][0].config).not.toHaveProperty(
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
        reason: 'invalid api key',
      };
    });
    renderPage();
    pasteKey();
    fireEvent.click(screen.getByRole('button', { name: 'Save and check' }));

    expect(
      await screen.findByText(
        /The provider refused this key. Nothing was saved./,
      ),
    ).toBeTruthy();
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
      await screen.findByText(/could not reach the provider/),
    ).toBeTruthy();
    expect(saveAsync).not.toHaveBeenCalled();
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
        inputTokens: 1_200_000,
        outputTokens: 600_000,
        pricingStatus: 'unpriced',
      },
    ];
    renderPage(proxy());

    expect(screen.getByRole('heading', { name: "What's left" })).toBeTruthy();
    expect(screen.getByText('Not visible to Station')).toBeTruthy();
    expect(screen.getByText('1.8M tokens')).toBeTruthy();
    expect(screen.getByText('Not priced')).toBeTruthy();
    expect(screen.queryByRole('meter')).toBeNull();
  });

  test('a local provider lists each model with its use and size, and costs nothing', () => {
    state.agents = [
      {
        slug: 'coder',
        name: 'Coder',
        execution: { modelConnectionId: 'ollama', modelId: 'qwen3:30b' },
      },
    ];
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

    expect(screen.getByText('Chat · Used by Coder · 18.6 GB')).toBeTruthy();
    // A model nothing picked has no recorded role, and no size when none was reported.
    expect(screen.getByText('Not used yet')).toBeTruthy();
    expect(screen.getByText('Free · runs locally')).toBeTruthy();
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
    expect(screen.queryByText('Sent, last 7 days')).toBeNull();
    expect(screen.queryByRole('meter')).toBeNull();
  });
});
