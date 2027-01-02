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
const apply = vi.fn(async (): Promise<unknown> => ({}));
const readApplication = vi.fn();
let accounts:
  | {
      activeProfileRef: string | null;
      accounts: Array<{ ref: string | null; label: string; authState: string }>;
    }
  | undefined;

vi.mock('@kontourai/station-sdk', () => ({
  useModelConnectionsQuery: () => ({ data: state.providers }),
  useCheckProviderFormatsMutation: () => ({
    mutateAsync: checkFormats,
    isPending: false,
  }),
  usePluginVisibilityQuery: () => ({ isSuccess: state.operator }),
  ProviderFormatsUnsupportedError: class extends Error {},
  useApplyCredentialProfileMutation: () => ({
    mutateAsync: apply,
    variables: undefined,
  }),
  useCredentialRecoveryQuery: () => ({
    data: {
      application: {
        capability: 'restart_resume',
        activeProfileRef: accounts?.activeProfileRef,
      },
    },
    refetch: async () => ({
      isError: false,
      data: { application: readApplication() },
    }),
  }),
}));
vi.mock('@kontourai/station-sdk/engine-accounts', () => ({
  useEngineAccountsQuery: () => ({ data: accounts, refetch: vi.fn() }),
}));
let authorityKey = 'test';
vi.mock('../../../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => ({
    apiBase: 'http://station.test',
    authorityKey,
    isCurrent: () => true,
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

function renderPicker(
  engine: 'claude' | 'codex' = 'claude',
  onChange: (proxyId: string) => void = vi.fn(),
  showEnvironment?: boolean,
  given: { config?: Record<string, unknown>; managedLocked?: boolean } = {},
) {
  return render(picker(engine, onChange, showEnvironment, given));
}

function picker(
  engine: 'claude' | 'codex',
  onChange: (proxyId: string) => void,
  showEnvironment?: boolean,
  given: { config?: Record<string, unknown>; managedLocked?: boolean } = {},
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
          config: given.config ?? {},
          prerequisites: [],
        } as never
      }
      engineName={name}
      engine={engine}
      onChange={onChange}
      onConfigChange={async () => true}
      {...(showEnvironment === undefined ? {} : { showEnvironment })}
      managedLocked={given.managedLocked}
      saving={false}
      feedback={null}
    />
  );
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
  authorityKey = 'test';
  accounts = undefined;
  apply.mockClear();
  readApplication.mockReset();
  state.operator = true;
  checkFormats.mockReset();
  checkFormats.mockResolvedValue({ formats: {}, checkedAt: 'now' });
});

describe('a hub, from the engine', () => {
  const link = () => screen.queryByRole('link', { name: 'Add a hub or proxy' });

  test.each(['claude', 'codex'] as const)(
    '%s links straight to the hub setup',
    (engine) => {
      renderPicker(engine);
      expect(link()?.getAttribute('href')).toBe(
        `/customize/providers/new?service=proxy&engine=${engine}`,
      );
    },
  );

  test('a device that may not check a provider, or an engine the policy holds, is not sent there', () => {
    state.operator = false;
    const { unmount } = renderPicker();
    expect(link()).toBeNull();
    expect(screen.getByLabelText('Provider')).toHaveProperty('disabled', true);
    unmount();
    state.operator = true;
    renderPicker('claude', vi.fn(), undefined, { managedLocked: true });
    expect(link()).toBeNull();
    expect(screen.getByLabelText('Provider')).toHaveProperty('disabled', true);
  });

  test('choosing a hub asks first, names what it clears, and Cancel changes nothing', () => {
    state.providers = [provider('hub', 'Team hub', {}, ANTHROPIC)];
    const onChange = vi.fn();
    renderPicker('claude', onChange, undefined, {
      config: { envConfigured: ['TOKEN'], configHome: '/x', defaultModel: 'm' },
    });
    const select = screen.getByLabelText('Provider') as HTMLSelectElement;
    fireEvent.change(select, { target: { value: 'hub' } });
    const dialog = screen.getByRole('dialog');
    expect(dialog.textContent).toContain('Route Claude Code through Team hub?');
    expect(dialog.textContent).toContain(
      "This affects every Claude Code chat on this Station, including ones already open. Claude Code's own sign-in stops being used. It also clears Claude Code's saved environment variables, config folder setting and default model.",
    );
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(onChange).not.toHaveBeenCalled();
    expect(select.value).toBe('custom');

    fireEvent.change(select, { target: { value: 'hub' } });
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', {
        name: 'Route Claude Code',
      }),
    );
    expect(onChange).toHaveBeenCalledExactlyOnceWith('hub');
  });

  test('the hub in use is named with its address', () => {
    state.providers = [
      provider('home', 'Home hub', {}, ANTHROPIC),
      provider('work', 'Work hub', {}, ANTHROPIC),
    ];
    renderPicker('claude', vi.fn(), undefined, {
      config: { proxyConnectionId: 'work' },
    });
    expect(
      screen.getByText(/address and key saved for Work hub \(work\.test\)/),
    ).toBeTruthy();
  });

  test('two hubs stay apart by name, and one that is turned off is not listed', () => {
    state.providers = [
      provider('home', 'Home hub', {}, ANTHROPIC),
      provider('work', 'Work hub', {}, ANTHROPIC),
      provider('old', 'Old hub', { enabled: false }, ANTHROPIC),
    ];
    renderPicker();
    expect(
      options('Through a proxy').map((option) => option.text?.split(' ·')[0]),
    ).toEqual(['Home hub', 'Work hub']);
    expect(screen.queryByText(/Old hub/)).toBeNull();
  });

  test('custom settings can be left for the own sign-in, with what that clears', () => {
    const onChange = vi.fn();
    renderPicker('claude', onChange, undefined, {
      config: { envConfigured: ['TOKEN'] },
    });
    const select = screen.getByLabelText('Provider') as HTMLSelectElement;
    expect(select.value).toBe('custom');
    fireEvent.change(select, { target: { value: '' } });
    const dialog = screen.getByRole('dialog');
    expect(dialog.textContent).toContain(
      "It also clears Claude Code's saved environment variables.",
    );
    fireEvent.click(within(dialog).getByRole('button', { name: /^Use / }));
    expect(onChange).toHaveBeenCalledExactlyOnceWith('');
  });

  test.each<{
    what: string;
    change?: () => void;
    engine?: 'claude' | 'codex';
    given?: { config?: Record<string, unknown>; managedLocked?: boolean };
  }>([
    {
      what: 'the access',
      change: () => {
        authorityKey = 'other';
      },
    },
    {
      what: 'operator access',
      change: () => {
        state.operator = false;
      },
    },
    { what: 'the engine', engine: 'codex' },
    {
      what: 'the hub',
      change: () => {
        state.providers = [
          provider('hub', 'Team hub', { enabled: false }, ANTHROPIC),
        ];
      },
    },
    {
      what: 'the format check for the same hub',
      change: () => {
        const hub = provider('hub', 'Team hub', {}, ANTHROPIC);
        state.providers = [
          {
            ...hub,
            readinessEvidence: {
              ...hub.readinessEvidence,
              check: {
                ...hub.readinessEvidence.check,
                formatsCheckedAt: '2026-12-28T10:00:00Z',
              },
            },
          },
        ];
      },
    },
    {
      what: 'the hub address',
      change: () => {
        const hub = provider('hub', 'Team hub', {}, ANTHROPIC);
        state.providers = [
          {
            ...hub,
            config: { ...hub.config, baseUrl: 'https://changed.test' },
          },
        ];
      },
    },
    { what: 'the saved route', given: { config: { proxyConnectionId: 'x' } } },
    { what: 'the policy', given: { managedLocked: true } },
  ])(
    'the question closes unanswered when $what changes under it',
    ({ change, engine = 'claude', given }) => {
      const both = { ...ANTHROPIC, 'openai-responses': 'answers' };
      state.providers = [provider('hub', 'Team hub', {}, both)];
      const onChange = vi.fn();
      const { rerender } = renderPicker('claude', onChange);
      fireEvent.change(screen.getByLabelText('Provider'), {
        target: { value: 'hub' },
      });
      expect(screen.getByRole('dialog')).toBeTruthy();
      change?.();
      rerender(picker(engine, onChange, undefined, given));
      expect(screen.queryByRole('dialog')).toBeNull();
      authorityKey = 'test';
      state.operator = true;
      state.providers = [provider('hub', 'Team hub', {}, both)];
      rerender(picker('claude', onChange));
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(onChange).not.toHaveBeenCalled();
    },
  );

  test('going back to the own sign-in asks, too', () => {
    state.providers = [provider('hub', 'Team hub', {}, ANTHROPIC)];
    const onChange = vi.fn();
    renderPicker('claude', onChange, undefined, {
      config: { proxyConnectionId: 'hub' },
    });
    fireEvent.change(screen.getByLabelText('Provider'), {
      target: { value: '' },
    });
    const dialog = screen.getByRole('dialog');
    expect(dialog.textContent).toMatch(/Use .+ for Claude Code\?/);
    expect(dialog.textContent).not.toContain('stops being used');
    fireEvent.click(within(dialog).getByRole('button', { name: /^Use / }));
    expect(onChange).toHaveBeenCalledExactlyOnceWith('');
  });
});

test('an unknown active account stays distinct from the first choice, including after Cancel', () => {
  accounts = {
    activeProfileRef: 'gone',
    accounts: [
      { ref: 'work', label: 'Work', authState: 'authenticated' },
      { ref: 'old', label: 'Old', authState: 'unauthenticated' },
    ],
  };
  renderPicker();
  const select = screen.getByLabelText('Account') as HTMLSelectElement;
  expect(select.selectedOptions[0].text).toBe('Current account unavailable');
  expect(screen.getByRole('option', { name: 'Old' })).toHaveProperty(
    'disabled',
    true,
  );
  fireEvent.change(select, { target: { value: 'work' } });
  expect(screen.getByRole('dialog').textContent).toContain('may be billed');
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(select.selectedOptions[0].text).toBe('Current account unavailable');
  expect(apply).not.toHaveBeenCalled();
  fireEvent.change(select, { target: { value: 'work' } });
  fireEvent.click(screen.getByRole('button', { name: 'Check and switch' }));
  expect(apply).toHaveBeenCalledExactlyOnceWith({
    id: 'claude',
    ref: 'work',
    confirmed: true,
  });
});

test.each([
  ['is the active one', { activeProfileRef: 'work' }, 'Switched'],
  ['is still the old one', { activeProfileRef: 'gone' }, /^Not switched:/],
])(
  'a switch whose answer got lost is looked up, never sent again: the account %s',
  async (_, application, says) => {
    accounts = {
      activeProfileRef: 'gone',
      accounts: [{ ref: 'work', label: 'Work', authState: 'authenticated' }],
    };
    apply.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    readApplication.mockReturnValue(application);
    renderPicker();
    fireEvent.change(screen.getByLabelText('Account'), {
      target: { value: 'work' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Check and switch' }));
    expect(await screen.findByText(says)).toBeTruthy();
    expect(apply).toHaveBeenCalledOnce();
    // Trying again can cost money, so it goes through the question again.
    expect(screen.queryByRole('button', { name: 'Switch again' })).toBeNull();
  },
);

describe('the route picker groups proxies by what the engine can use (customize-12b)', () => {
  test('a proxy that answers the engine’s format is offered, and one that does not is in the disabled group with the format reason', () => {
    state.providers = [
      provider('cliproxy', 'CLIProxy', {}, ANTHROPIC),
      provider('zai', 'Z.AI Coding Plan', {}, OPENAI_ONLY),
    ];
    renderPicker('claude');

    expect(options('Through a proxy')).toEqual([
      { text: 'CLIProxy · Anthropic format supported', disabled: false },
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
      { text: 'Gateway · OpenAI Responses format supported', disabled: false },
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
      { text: 'Known · Anthropic format supported', disabled: false },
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
      { text: 'Known · Anthropic format supported', disabled: false },
    ]);
  });

  test('Sol 4: on a host that cannot check formats, choosing a healthy keyed proxy requests a save once confirmed', async () => {
    const { ProviderFormatsUnsupportedError } = await import(
      '@kontourai/station-sdk'
    );
    checkFormats.mockRejectedValue(new ProviderFormatsUnsupportedError());
    state.providers = [addedProxy('legacy', 'Legacy proxy')];
    const onChange = vi.fn();
    renderPicker('claude', onChange);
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
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', {
        name: 'Route Claude Code',
      }),
    );
    expect(onChange).toHaveBeenCalledExactlyOnceWith('legacy');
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

describe('the environment editor is the engine-launch-settings preview', () => {
  test.each(['claude', 'codex'] as const)(
    '%s: no Environment editor by default',
    (engine) => {
      renderPicker(engine);
      expect(screen.queryByRole('button', { name: 'Add variable' })).toBeNull();
      // The rest of the card is unaffected.
      expect(screen.getByLabelText('Provider')).toBeTruthy();
    },
  );

  test.each(['claude', 'codex'] as const)(
    '%s: the editor shows when the preview is on',
    (engine) => {
      renderPicker(engine, vi.fn(), true);
      expect(screen.getByRole('button', { name: 'Add variable' })).toBeTruthy();
    },
  );

  test('the editor stays hidden when the preview is off', () => {
    renderPicker('claude', vi.fn(), false);
    expect(screen.queryByRole('button', { name: 'Add variable' })).toBeNull();
  });
});
