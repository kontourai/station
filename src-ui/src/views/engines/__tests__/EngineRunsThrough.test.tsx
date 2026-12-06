/**
 * @vitest-environment jsdom
 *
 * The route picker on an engine's page (customize-12b): proxies this engine can
 * use, grouped apart from the ones it cannot, each with the reason from its own
 * request format.
 */

import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const state: { providers: unknown[]; operator: boolean } = {
  providers: [],
  operator: true,
};
const checkFormats = vi.fn();

vi.mock('@kontourai/station-sdk', () => ({
  useModelConnectionsQuery: () => ({ data: state.providers }),
  useCheckProviderFormatsMutation: () => ({
    mutateAsync: checkFormats,
    isPending: false,
  }),
  usePluginVisibilityQuery: () => ({ isSuccess: state.operator }),
  ProviderFormatsUnsupportedError: class extends Error {},
  useApplyCredentialProfileMutation: () => ({
    mutate: vi.fn(),
    isPending: false,
    isError: false,
  }),
  useCredentialRecoveryQuery: () => ({ data: undefined }),
}));
vi.mock('@kontourai/station-sdk/engine-accounts', () => ({
  useEngineAccountsQuery: () => ({ data: undefined, refetch: vi.fn() }),
}));
vi.mock('../../../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => ({
    apiBase: 'http://station.test',
    authorityKey: 'test',
  }),
}));
vi.mock('../../../contexts/NavigationContext', () => {
  const navigation = () => ({ navigate: vi.fn() });
  return {
    useNavigation: (
      selector?: (value: ReturnType<typeof navigation>) => unknown,
    ) => (selector ? selector(navigation()) : navigation()),
    useNavigationActions: navigation,
  };
});

import { EngineRunsThrough } from '../EngineRunsThrough';

function provider(
  id: string,
  name: string,
  overrides: Record<string, unknown> = {},
  formats?: Record<string, string>,
) {
  return {
    id,
    kind: 'model',
    type: 'openai-compat',
    name,
    enabled: true,
    status: 'ready',
    capabilities: ['llm'],
    // Added by its address, as a proxy is: only those are routed from here.
    config: {
      baseUrl: `http://${id}.test`,
      apiKeyConfigured: true,
      isProxy: true,
    },
    prerequisites: [],
    lastCheckedAt: null,
    readinessEvidence: {
      evidenceVersion: 1,
      level: 'prerequisite-ready',
      observedAt: '2026-11-30T10:00:00.000Z',
      freshness: 'fresh',
      summary: 'ok',
      smoke: { status: 'not-tested', freshness: 'unknown', turnLimit: 1 },
      check: {
        status: 'passed',
        checkedAt: '2026-11-30T10:00:00.000Z',
        ...(formats ? { formats } : {}),
      },
    },
    ...overrides,
  };
}

const ANTHROPIC = {
  'openai-chat': 'answers',
  'openai-responses': 'does-not-answer',
  'anthropic-messages': 'answers',
};
const OPENAI_ONLY = {
  'openai-chat': 'answers',
  'openai-responses': 'does-not-answer',
  'anthropic-messages': 'does-not-answer',
};

function pickerElement(
  engine: 'claude' | 'codex' = 'claude',
  handlers: {
    onChange?: (config: Record<string, unknown>) => void;
    onSave?: () => void;
    /** The provider the page is holding as the engine's choice. */
    selected?: string;
  } = {},
) {
  const name = engine === 'claude' ? 'Claude Code' : 'Codex';
  return (
    <EngineRunsThrough
      connection={
        {
          id: engine,
          kind: 'agent',
          type: engine,
          name,
          enabled: true,
          status: 'ready',
          capabilities: [],
          config: handlers.selected
            ? { proxyConnectionId: handlers.selected }
            : {},
          prerequisites: [],
        } as never
      }
      engineName={name}
      engine={engine}
      onChange={handlers.onChange ?? vi.fn()}
      onSave={handlers.onSave ?? vi.fn()}
      saving={false}
      savedProxyId=""
    />
  );
}

function renderPicker(
  engine: 'claude' | 'codex' = 'claude',
  handlers: Parameters<typeof pickerElement>[1] = {},
) {
  return render(pickerElement(engine, handlers));
}

function options(group: string) {
  const optgroup = screen
    .getByLabelText('Provider')
    .querySelector(`optgroup[label="${group}"]`);
  return Array.from(optgroup?.querySelectorAll('option') ?? []).map(
    (option) => ({
      text: option.textContent,
      disabled: option.disabled,
    }),
  );
}

beforeEach(() => {
  state.providers = [];
  state.operator = true;
  checkFormats.mockReset();
  checkFormats.mockResolvedValue({ formats: {}, checkedAt: 'now' });
});

describe('the route picker groups proxies by what the engine can use (customize-12b)', () => {
  test('a proxy that answers the engine’s format is offered, and one that does not is in the disabled group with the format reason', () => {
    state.providers = [
      provider('cliproxy', 'CLIProxy', {}, ANTHROPIC),
      provider('zai', 'Z.AI Coding Plan', {}, OPENAI_ONLY),
    ];
    renderPicker('claude');

    expect(options('Through a proxy')).toEqual([
      { text: 'CLIProxy · Answers in Anthropic format', disabled: false },
    ]);
    expect(options("Can't be used by Claude Code")).toEqual([
      {
        text: 'Z.AI Coding Plan · Not an Anthropic-format address',
        disabled: true,
      },
    ]);
  });

  test('Codex needs Responses: the same proxies sort the other way', () => {
    state.providers = [
      provider('cliproxy', 'CLIProxy', {}, ANTHROPIC),
      provider(
        'gateway',
        'Gateway',
        {},
        { ...OPENAI_ONLY, 'openai-responses': 'answers' },
      ),
    ];
    renderPicker('codex');

    expect(options('Through a proxy')).toEqual([
      { text: 'Gateway · Answers in OpenAI Responses format', disabled: false },
    ]);
    expect(options("Can't be used by Codex")).toEqual([
      {
        text: 'CLIProxy · Not an OpenAI Responses-format address',
        disabled: true,
      },
    ]);
  });

  test('the reason is the format, not only "its last check failed"', () => {
    const failed = provider('broken', 'Broken');
    failed.readinessEvidence.check = {
      status: 'failed',
      checkedAt: '2026-11-30T10:00:00.000Z',
      reason: 'The provider did not accept the key.',
      source: 'explicit-test',
    } as never;
    state.providers = [failed, provider('zai', 'Z.AI', {}, OPENAI_ONLY)];
    renderPicker('claude');

    const reasons = options("Can't be used by Claude Code").map(
      (option) => option.text,
    );
    expect(reasons).toContain('Broken · its last check failed');
    expect(reasons).toContain('Z.AI · Not an Anthropic-format address');
  });

  test('a proxy whose format could not be confirmed says so, and is not offered', () => {
    state.providers = [
      provider(
        'slow',
        'Slow',
        {},
        { ...ANTHROPIC, 'anthropic-messages': 'unknown' },
      ),
    ];
    renderPicker('claude');

    expect(options("Can't be used by Claude Code")).toEqual([
      {
        text: 'Slow · Its Anthropic format could not be confirmed',
        disabled: true,
      },
    ]);
    expect(options('Through a proxy')).toEqual([]);
  });

  test('a proxy with no key is not offered, and the reason is the keyless rule', () => {
    state.providers = [
      provider(
        'open',
        'Open',
        { config: { baseUrl: 'http://open.test', isProxy: true } },
        ANTHROPIC,
      ),
    ];
    renderPicker('claude');

    expect(options("Can't be used by Claude Code")).toEqual([
      {
        text: 'Open · Engines can only be routed through a proxy that has a key',
        disabled: true,
      },
    ]);
  });

  test('a proxy saved with no address is never offered or checked, whatever it once answered', () => {
    state.providers = [
      provider(
        'legacy',
        'Legacy proxy',
        { config: { baseUrl: '', apiKeyConfigured: true, isProxy: true } },
        ANTHROPIC,
      ),
    ];
    renderPicker('claude');

    expect(options('Through a proxy')).toEqual([]);
    expect(options("Can't be used by Claude Code")).toEqual([
      { text: 'Legacy proxy · it has no server address', disabled: true },
    ]);
    expect(screen.queryByRole('button', { name: 'Check' })).toBeNull();
  });

  test('a local Ollama is listed as one Station cannot route to', () => {
    state.providers = [
      provider('local', 'Ollama', { type: 'ollama', config: {} }),
    ];
    renderPicker('claude');

    expect(options("Can't be used by Claude Code")).toEqual([
      {
        text: "Ollama · Station can't route Claude Code to a local Ollama",
        disabled: true,
      },
    ]);
  });

  const addedProxy = (id: string, name: string) =>
    provider(id, name, {
      config: {
        baseUrl: `http://${id}.test`,
        apiKeyConfigured: true,
        isProxy: true,
      },
    });
  const check = () => screen.queryByRole('button', { name: 'Check' });

  test('a proxy with no stored answer is not chosen, says so, and is never asked on its own', () => {
    state.providers = [addedProxy('new', 'New proxy')];
    renderPicker('claude');

    expect(options('Through a proxy')).toEqual([]);
    expect(options("Can't be used by Claude Code")).toEqual([
      { text: 'New proxy · Not checked yet', disabled: true },
    ]);
    expect(checkFormats).not.toHaveBeenCalled();
  });

  test('the operator is offered Check for it, and pressing it asks that proxy once', async () => {
    state.providers = [addedProxy('new', 'New proxy')];
    renderPicker('claude');

    fireEvent.click(check() as HTMLElement);

    await waitFor(() => expect(checkFormats).toHaveBeenCalledWith('new'));
    expect(checkFormats).toHaveBeenCalledTimes(1);
  });

  test('a device that may not ask sees what is stored, or Not checked yet, and no Check', () => {
    state.operator = false;
    state.providers = [
      addedProxy('new', 'New proxy'),
      provider('known', 'Known', {}, ANTHROPIC),
    ];
    renderPicker('claude');

    expect(check()).toBeNull();
    expect(options('Through a proxy')).toEqual([
      { text: 'Known · Answers in Anthropic format', disabled: false },
    ]);
    expect(options("Can't be used by Claude Code")).toEqual([
      { text: 'New proxy · Not checked yet', disabled: true },
    ]);
    expect(checkFormats).not.toHaveBeenCalled();
  });

  /** A service preset: no `isProxy` and no named format, so not added by address. */
  const preset = (formats?: Record<string, string>) =>
    provider(
      'zai',
      'Z.AI API',
      { config: { baseUrl: 'http://zai.test', apiKeyConfigured: true } },
      formats,
    );

  test('R3: a service preset is blocked with the proxy-address reason, with no Check and no promise of one', () => {
    state.providers = [preset()];
    renderPicker('claude');

    expect(check()).toBeNull();
    expect(options('Through a proxy')).toEqual([]);
    expect(options("Can't be used by Claude Code")).toEqual([
      {
        text: 'Z.AI API · Station routes Claude Code only through a proxy address',
        disabled: true,
      },
    ]);
    expect(screen.queryByText(/not checked yet/i)).toBeNull();
  });

  test('R3: a service preset with stored answers is still blocked: a preset is never routed from here', () => {
    state.providers = [preset(ANTHROPIC)];
    renderPicker('claude');

    expect(options('Through a proxy')).toEqual([]);
    expect(options("Can't be used by Claude Code")).toEqual([
      {
        text: 'Z.AI API · Station routes Claude Code only through a proxy address',
        disabled: true,
      },
    ]);
  });

  test('Sol 6: a host that cannot check formats says to update Station, and the picker still works', async () => {
    const { ProviderFormatsUnsupportedError } = await import(
      '@kontourai/station-sdk'
    );
    checkFormats.mockRejectedValue(new ProviderFormatsUnsupportedError());
    state.providers = [
      addedProxy('new', 'New proxy'),
      provider('known', 'Known', {}, ANTHROPIC),
    ];
    renderPicker('claude');

    fireEvent.click(check() as HTMLElement);

    expect((await screen.findByRole('alert')).textContent).toBe(
      "This Station can't check formats. Update Station to check them.",
    );
    // What is stored is still chosen from.
    expect(
      options('Through a proxy').filter((option) => /Known/.test(option.text)),
    ).toEqual([
      { text: 'Known · Answers in Anthropic format', disabled: false },
    ]);
  });

  test('Sol 4: on a host that cannot check formats, a keyed healthy proxy with no stored answers is chosen and saved as before', async () => {
    const { ProviderFormatsUnsupportedError } = await import(
      '@kontourai/station-sdk'
    );
    checkFormats.mockRejectedValue(new ProviderFormatsUnsupportedError());
    state.providers = [addedProxy('legacy', 'Legacy proxy')];
    const onChange = vi.fn();
    const onSave = vi.fn();
    const { rerender } = renderPicker('claude', { onChange, onSave });
    // Before the host is known to be old, a proxy with no answers is not chosen.
    expect(options('Through a proxy')).toEqual([]);

    fireEvent.click(check() as HTMLElement);
    await screen.findByRole('alert');

    expect(options('Through a proxy')).toEqual([
      { text: 'Legacy proxy', disabled: false },
    ]);
    fireEvent.change(screen.getByLabelText('Provider'), {
      target: { value: 'legacy' },
    });
    expect(onChange).toHaveBeenCalledWith({ proxyConnectionId: 'legacy' });

    // The page's own save action then keeps the original choice.
    rerender(pickerElement('claude', { onChange, onSave, selected: 'legacy' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  test('Sol 4: the older-host path never offers what the legacy picker never did: a preset, a keyless proxy, a failing one', async () => {
    const { ProviderFormatsUnsupportedError } = await import(
      '@kontourai/station-sdk'
    );
    checkFormats.mockRejectedValue(new ProviderFormatsUnsupportedError());
    const keyless = addedProxy('open', 'Open');
    keyless.config = { baseUrl: 'http://open.test', isProxy: true } as never;
    state.providers = [addedProxy('legacy', 'Legacy proxy'), keyless, preset()];
    renderPicker('claude');
    fireEvent.click(
      screen.getAllByRole('button', { name: 'Check' })[0] as HTMLElement,
    );
    await screen.findAllByRole('alert');

    expect(options('Through a proxy')).toEqual([
      { text: 'Legacy proxy', disabled: false },
    ]);
  });

  test('a proxy that has answered is never asked again, and a failing one is never asked', () => {
    state.providers = [
      provider('known', 'Known', {}, ANTHROPIC),
      provider('failing', 'Failing', {
        readinessEvidence: {
          evidenceVersion: 1,
          level: 'prerequisite-ready',
          observedAt: '2026-11-30T10:00:00.000Z',
          freshness: 'fresh',
          summary: 'x',
          smoke: { status: 'not-tested', freshness: 'unknown', turnLimit: 1 },
          check: { status: 'failed', checkedAt: '2026-11-30T10:00:00.000Z' },
        },
      }),
    ];
    renderPicker('claude');

    expect(checkFormats).not.toHaveBeenCalled();
    expect(
      within(screen.getByLabelText('Provider')).getByText(/Known/),
    ).toBeTruthy();
  });
});
