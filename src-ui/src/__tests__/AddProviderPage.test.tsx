/**
 * @vitest-environment jsdom
 *
 * Add a provider: choose a service, add its key, check it, then use it.
 * Nothing is saved until the check passes.
 */

import type { ModelConnectionConfig } from '@kontourai/station-contracts/tool';
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const order: string[] = [];
const checkAsync = vi.fn();
const saveAsync = vi.fn();
const testAsync = vi.fn();
const routeMutate = vi.fn();
const refetchModels = vi.fn();
const { navigateMock } = vi.hoisted(() => ({ navigateMock: vi.fn() }));
const state: { signedIn: string[]; engines: unknown[] } = {
  signedIn: [],
  engines: [],
};

vi.mock('@kontourai/station-sdk', async () => {
  // The real error class, so a refusal in these tests is the object the SDK
  // throws for an answered request.
  const { StationHttpError } = await vi.importActual<
    typeof import('@kontourai/station-sdk/client')
  >('@kontourai/station-sdk/client');
  class ConnectionModelSelectionError extends Error {
    modelOptions: unknown[];
    constructor(message: string, modelOptions: unknown[]) {
      super(message);
      this.modelOptions = modelOptions;
    }
  }
  return {
    useEngineConnectionsQuery: () => ({ data: state.engines }),
    useAwsProfilesQuery: () => ({
      data: { profiles: ['work', 'sandbox'], available: true },
      isLoading: false,
      isError: false,
    }),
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
      mutateAsync: vi.fn(),
      isPending: false,
    }),
    useSaveAgentConnectionMutation: () => ({
      mutate: routeMutate,
      isPending: false,
    }),
    usePluginVisibilityQuery: () => ({ isSuccess: true }),
    ProviderFormatsUnsupportedError: class extends Error {},
    ConnectionCheckUnsupportedError: class extends Error {},
    ConnectionModelSelectionError,
    StationHttpError,
  };
});
vi.mock('@kontourai/station-sdk/engine-accounts', () => ({
  useEngineAccountsQuery: () => ({
    data: {
      accounts: [
        { ref: null, label: 'Default', authState: 'authenticated' },
        { ref: 'work', label: 'Work', authState: 'authenticated' },
      ],
    },
  }),
}));
vi.mock('../views/providers/useSubscriptionProviders', () => ({
  useSubscriptionProviders: () => ({
    providers: state.signedIn.map((id) => ({ id })),
    pending: false,
  }),
}));
let authorityKey = 'test';
vi.mock('../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => ({
    apiBase: 'http://station.test',
    authorityKey,
    isCurrent: () => true,
  }),
}));
vi.mock('../contexts/NavigationContext', () => {
  const navigation = () => ({ navigate: navigateMock });
  return {
    useNavigation: (
      selector?: (state: ReturnType<typeof navigation>) => unknown,
    ) => (selector ? selector(navigation()) : navigation()),
    useNavigationActions: navigation,
  };
});

import { StationHttpError } from '@kontourai/station-sdk';
import { AddProviderPage } from '../views/providers/AddProviderPage';

const KEY = 'placeholder-key-not-real';

function renderPage(
  saved: Array<{
    id: string;
    type: string;
    name?: string;
    config: Record<string, unknown>;
  }> = [],
) {
  return render(
    <AddProviderPage
      saved={saved.map((item) => savedRecord(item))}
      detected={{ ollama: false, bedrock: false }}
    />,
  );
}

function choose(name: string) {
  fireEvent.click(screen.getByRole('button', { name }));
}

/** What the save returns: the record the Station holds, which carries no key. */
function savedRecord(
  overrides: Record<string, unknown> = {},
): ModelConnectionConfig {
  return {
    id: 'saved-id',
    kind: 'model',
    type: 'openai-compat',
    name: 'Z.AI Coding Plan',
    enabled: true,
    capabilities: ['llm'],
    config: { baseUrl: 'https://api.z.ai/api/coding/paas/v4' },
    status: 'ready',
    prerequisites: [],
    lastCheckedAt: null,
    ...overrides,
  };
}

beforeEach(() => {
  authorityKey = 'test';
  refetchModels.mockReset();
  order.length = 0;
  navigateMock.mockReset();
  checkAsync.mockReset();
  saveAsync.mockReset();
  routeMutate.mockReset();
  testAsync.mockReset();
  state.signedIn = [];
  state.engines = [];
  window.history.replaceState({}, '', '/customize/providers/new');
  checkAsync.mockImplementation(async () => {
    order.push('check');
    return {
      status: 'passed',
      checkedAt: 'now',
      models: [
        { id: 'glm-5.3', name: 'GLM 5.3' },
        { id: 'glm-5.3-air', name: 'GLM 5.3 Air' },
      ],
      testMessage: 'not-sent',
    };
  });
  saveAsync.mockImplementation(async () => {
    order.push('save');
    return savedRecord();
  });
  testAsync.mockImplementation(async () => {
    order.push('test');
    return { healthy: true };
  });
});

describe('Add provider: pick a service', () => {
  test('ways are grouped by service, with one search box and the long tail folded', () => {
    renderPage();

    // The search is the kit's field, labelled like Add engine's.
    expect(screen.getAllByRole('searchbox')).toHaveLength(1);
    expect(screen.getByLabelText('Find a provider')).toBe(
      screen.getByRole('searchbox'),
    );
    const anthropic = screen.getByRole('region', { name: 'Anthropic' });
    expect(
      within(anthropic).getByRole('button', { name: 'Claude subscription' }),
    ).toBeTruthy();
    expect(
      within(anthropic).getByRole('button', { name: 'Claude API' }),
    ).toBeTruthy();
    const zai = screen.getByRole('region', { name: 'Z.AI' });
    expect(within(zai).getAllByText('New preset')).toHaveLength(2);
    // The long tail is one folded line until asked for.
    expect(screen.queryByRole('button', { name: 'Groq' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /\d+ more/ }));
    expect(screen.getByRole('button', { name: 'Groq' })).toBeTruthy();
  });

  test('a way already added is marked, and opens its own page instead of being offered again', () => {
    renderPage([{ id: 'ollama-1', type: 'ollama', config: {} }]);

    const own = screen.getByRole('region', { name: 'Run your own' });
    // Colour is for health: "Added" is a grey pill, never a green one.
    expect(
      within(own).getByText('Added').closest('.status-pill')?.className,
    ).toContain('status-pill--neutral');
    fireEvent.click(within(own).getByRole('button', { name: 'Ollama' }));
    expect(navigateMock).toHaveBeenCalledWith('/customize/providers/ollama-1');
  });

  test('a subscription sends the person to where the engine owns the sign-in', () => {
    renderPage();
    choose('Claude subscription');
    expect(navigateMock).toHaveBeenCalledWith('/customize/engines/claude');
  });

  test('a signed-in subscription is marked with its accounts and opens its page', () => {
    state.signedIn = ['claude'];
    renderPage();

    expect(
      screen.getByText('Added · 2 accounts').closest('.status-pill')?.className,
    ).toContain('status-pill--neutral');
    choose('Claude subscription');
    expect(navigateMock).toHaveBeenCalledWith(
      '/customize/providers/signed-in/claude',
    );
  });

  test('searching a service finds every way in', () => {
    renderPage();
    fireEvent.change(screen.getByRole('searchbox'), {
      target: { value: 'anthropic' },
    });
    expect(
      screen.getByRole('button', { name: 'Claude subscription' }),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Claude API' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Ollama' })).toBeNull();
  });

  test.each([
    'hub',
    'proxy',
    'gateway',
    'CLIProxy',
    'CLIProxyAPI',
    'litellm',
    'LM Studio',
  ])('searching %s finds the way to add a hub', (query) => {
    renderPage();
    fireEvent.change(screen.getByLabelText('Find a provider'), {
      target: { value: query },
    });
    expect(screen.getByRole('button', { name: 'Hub or proxy' })).toBeTruthy();
  });

  test('a hub comes first, with the shared plug, and the services stay below it', () => {
    renderPage();
    const regions = screen
      .getAllByRole('region')
      .map((region) => region.getAttribute('aria-label') ?? region.textContent);
    expect(regions[0]).toContain('One address for many models');
    expect(screen.getByRole('button', { name: 'Claude API' })).toBeTruthy();
    const row = screen
      .getByRole('button', { name: 'Hub or proxy' })
      .closest('.page-row') as HTMLElement;
    expect(row.querySelector('.hub-icon svg')).toBeTruthy();
    expect(row.textContent).toContain(
      'CLIProxy, LiteLLM or another gateway. Check which engines can use it.',
    );
  });

  test('a link to the hub setup opens at its address', () => {
    window.history.replaceState(
      {},
      '',
      '/customize/providers/new?service=proxy',
    );
    // Another hub is no reason to send the person to it.
    renderPage([
      {
        id: 'first',
        type: 'openai-compat',
        config: { baseUrl: 'http://localhost:8317', isProxy: true },
      },
    ]);
    expect(
      screen.getByRole('textbox', {
        name: 'Address',
        description: /Station connects from its own computer/,
      }),
    ).toBeTruthy();
  });

  test('a detected Ollama server needs an address before Station checks it', async () => {
    window.history.replaceState(
      {},
      '',
      '/customize/providers/new?service=ollama',
    );
    checkAsync.mockResolvedValue({
      status: 'unreachable',
      checkedAt: '2026-12-29T15:00:00Z',
      models: [],
      testMessage: 'not-sent',
    });
    render(<AddProviderPage saved={[]} detected={{ ollama: true }} />);
    const address = screen.getByLabelText('Address');
    const button = screen.getByRole('button', {
      name: 'Check and add',
    }) as HTMLButtonElement;
    expect(screen.getByDisplayValue('http://localhost:11434')).toBe(address);
    fireEvent.click(screen.getByRole('button', { name: 'Advanced' }));
    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: 'Local lab' },
    });
    fireEvent.change(screen.getByLabelText('Default model'), {
      target: { value: 'local-model' },
    });
    expect(button.disabled).toBe(false);

    fireEvent.change(address, { target: { value: '   ' } });
    fireEvent.submit(address.closest('form') as Element);
    expect(checkAsync).not.toHaveBeenCalled();
    expect(address.getAttribute('placeholder')).toContain('localhost:11434');
    expect(button.disabled).toBe(true);
    expect(address.getAttribute('aria-describedby')).toBe(
      screen.getByText(/Add the server's address/).id,
    );

    const baseUrl = 'http://ollama.test:11434';
    fireEvent.change(address, { target: { value: baseUrl } });
    fireEvent.click(button);
    await screen.findByText(
      `Station could not reach ${baseUrl}. Nothing was saved.`,
    );
    expect(checkAsync).toHaveBeenCalledTimes(1);
    expect(checkAsync.mock.calls[0][0].connection).toMatchObject({
      type: 'ollama',
      name: 'Local lab',
      config: { baseUrl, defaultModel: 'local-model' },
    });
    expect(saveAsync).not.toHaveBeenCalled();

    fireEvent.change(address, { target: { value: '' } });
    fireEvent.blur(address);
    expect(screen.getByText(/Add the server's address/)).toBeTruthy();
    expect(screen.queryByText(/Station could not reach/)).toBeNull();
    expect(screen.getByDisplayValue('Local lab')).toBeTruthy();
    expect(screen.getByDisplayValue('local-model')).toBeTruthy();
    expect(checkAsync).toHaveBeenCalledTimes(1);
    expect(saveAsync).not.toHaveBeenCalled();
  });
});

describe('Add provider: the catalogue marks', () => {
  test('a brand with a mark wears it and every other service wears the neutral tile', () => {
    const { container } = renderPage();
    const marks = (region: string) =>
      Array.from(
        screen
          .getByRole('region', { name: region })
          .querySelectorAll('.brand-icon'),
      );
    expect(marks('Anthropic')).toHaveLength(2);

    for (const mark of marks('Anthropic'))
      expect(mark?.getAttribute('data-brand-key')).toBe('claude');
    for (const mark of marks('OpenAI'))
      expect(mark?.getAttribute('data-brand-key')).toBe('codex');
    for (const mark of marks('Google'))
      expect(mark?.getAttribute('data-brand-key')).toBe('gemini');
    for (const mark of marks('Z.AI')) {
      expect(mark?.getAttribute('data-brand-key')).toBeNull();
      // No saturated made-up colour: the flat initials tile.
      expect(mark?.className).not.toContain('identicon');
    }
    expect(container.querySelector('.brand-icon--identicon')).toBeNull();
  });
});

describe('Add provider: check first, save after', () => {
  function openZai() {
    renderPage();
    choose('Z.AI Coding Plan');
  }
  const pasteKey = () =>
    fireEvent.change(screen.getByLabelText(/^(Plan key|API key|Key)$/), {
      target: { value: KEY },
    });
  const press = () =>
    fireEvent.click(screen.getByRole('button', { name: 'Check and add' }));

  test('the key step says where to find the key and keeps address and model behind Advanced', () => {
    openZai();

    expect(
      screen.getByRole('heading', { name: 'Where to find the key' }),
    ).toBeTruthy();
    expect(screen.getByText(/Create a new key/)).toBeTruthy();
    expect(screen.getByText(/Paste it in the field above/)).toBeTruthy();
    expect(
      screen.getByText(
        /Nothing is saved until the key works\. If Z\.AI Coding Plan lists no models/,
      ),
    ).toBeTruthy();
    // The second step names what is being added.
    expect(screen.getByLabelText('2. Add key')).toBeTruthy();
    expect(screen.queryByLabelText('Default model')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Advanced' }));
    expect(screen.getByLabelText('Default model')).toBeTruthy();
  });

  test('Check stays off, with the reason beside it, until a key is pasted', () => {
    openZai();
    const button = screen.getByRole('button', {
      name: 'Check and add',
    }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(screen.getByText('Paste the key first.')).toBeTruthy();
    pasteKey();
    expect(button.disabled).toBe(false);
  });

  test('a refused key is explained, nothing is saved, and the key is not echoed', async () => {
    checkAsync.mockImplementation(async () => {
      order.push('check');
      return {
        status: 'failed',
        checkedAt: 'now',
        models: [],
        testMessage: 'not-sent',
      };
    });
    openZai();
    pasteKey();
    press();

    const refusal = await screen.findByText(/refused the key/);
    expect(refusal.textContent).toBe(
      'Z.AI Coding Plan refused the key. Check that it is a Coding Plan key, not a pay-per-use API key. Nothing was saved.',
    );
    // It sits inside the key's own field, and the field is drawn invalid with
    // the kit's own class (not only the attribute), so the red border shows.
    const field = screen.getByLabelText('Plan key');
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(field.classList.contains('control--invalid')).toBe(true);
    expect((screen.getByLabelText('Plan key') as HTMLInputElement).value).toBe(
      '',
    );
    expect(document.body.textContent).not.toContain(KEY);
    expect(order).toEqual(['check']);
    expect(saveAsync).not.toHaveBeenCalled();
  });

  test('the check runs first and the save follows only a pass, then the page says what was proved', async () => {
    openZai();
    pasteKey();
    press();

    await screen.findByText(
      /Connected\. Z\.AI Coding Plan answered and listed 2 models/,
    );
    expect(order).toEqual(['check', 'save', 'test']);
    expect(checkAsync.mock.calls[0][0].connection).toMatchObject({
      type: 'openai-compat',
      config: {
        baseUrl: 'https://api.z.ai/api/coding/paas/v4',
        apiKey: KEY,
      },
    });
    expect(saveAsync.mock.calls[0][0]).toMatchObject({ isNew: true });
    expect(screen.getByText(/GLM 5\.3 and GLM 5\.3 Air\./)).toBeTruthy();
    // The success callout is the shared positive one, not a hand-built block.
    expect(
      document.querySelector('[data-callout-id="provider-verified"]'),
    ).toBeTruthy();
    expect(document.querySelector('.add-provider__proved')).toBeNull();
    // A test message is claimed only when one was sent.
    expect(screen.queryByText(/test message was sent/)).toBeNull();
    // What can use it: Station's engine names its models; the engines that
    // cannot take it say so with a pill and the reason.
    expect(screen.getByText('What can use it')).toBeTruthy();
    expect(screen.getByText("Station's own engine")).toBeTruthy();
    expect(
      screen.getByText(
        'GLM 5.3 and GLM 5.3 Air appear in the model picker for Station chats.',
      ),
    ).toBeTruthy();
    expect(screen.getAllByText('Not offered')).toHaveLength(2);
    expect(
      screen.getByText(
        "Claude Code needs a provider that answers in Anthropic's format, through a proxy.",
      ),
    ).toBeTruthy();
    expect(
      screen.getByText(/OpenCode keeps its own provider setup/),
    ).toBeTruthy();
  });

  test('a test message is named when one was sent', async () => {
    checkAsync.mockResolvedValue({
      status: 'passed',
      checkedAt: 'now',
      models: [{ id: 'glm-5.3', name: 'GLM 5.3' }],
      testMessage: 'sent',
    });
    openZai();
    pasteKey();
    press();
    await screen.findByText(/A short test message was sent to confirm/);
  });

  test('a check that fails on the provider’s side says so in Station’s sentence, not as a refused key', async () => {
    checkAsync.mockResolvedValue({
      status: 'failed',
      checkedAt: 'now',
      models: [],
      testMessage: 'not-sent',
      reason: 'The provider had a problem on its side. Try again later.',
    });
    openZai();
    pasteKey();
    press();

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe(
      "Z.AI Coding Plan didn't pass the check. The provider had a problem on its side. Try again later. Check that it is a Coding Plan key, not a pay-per-use API key. Nothing was saved.",
    );
    expect(alert.textContent).not.toContain('refused the key');
    expect(alert.textContent).not.toContain('It said');
    expect(alert.textContent).not.toContain('.".');
    expect(saveAsync).not.toHaveBeenCalled();
  });

  test('an unreachable provider says why, in Station’s sentence', async () => {
    checkAsync.mockResolvedValue({
      status: 'unreachable',
      checkedAt: 'now',
      models: [],
      testMessage: 'not-sent',
      reason:
        'The address could not be found. Check the host name in the address.',
    });
    openZai();
    pasteKey();
    press();

    expect((await screen.findByText(/could not reach/)).textContent).toBe(
      'Station could not reach https://api.z.ai/api/coding/paas/v4, so it could not check the key. The address could not be found. Check the host name in the address. Nothing was saved.',
    );
    expect(saveAsync).not.toHaveBeenCalled();
  });

  test('a provider that cannot be reached is not saved either', async () => {
    checkAsync.mockResolvedValue({
      status: 'unreachable',
      checkedAt: 'now',
      models: [],
      testMessage: 'not-sent',
    });
    openZai();
    pasteKey();
    press();
    expect((await screen.findByText(/could not reach/)).textContent).toBe(
      'Station could not reach https://api.z.ai/api/coding/paas/v4, so it could not check the key. Nothing was saved.',
    );
    expect(saveAsync).not.toHaveBeenCalled();
    // The attempt is over, so the key is spent here too: a retry pastes it again.
    expect((screen.getByLabelText('Plan key') as HTMLInputElement).value).toBe(
      '',
    );
    expect(document.body.textContent).not.toContain(KEY);
  });

  test('a check that failed to run also leaves no key in the field', async () => {
    checkAsync.mockRejectedValue(new Error('request failed'));
    openZai();
    pasteKey();
    press();

    await screen.findByText(/Nothing was saved\./);
    expect((screen.getByLabelText('Plan key') as HTMLInputElement).value).toBe(
      '',
    );
    expect(saveAsync).not.toHaveBeenCalled();
  });

  test('a provider that lists no models leaves no key in the field either', async () => {
    checkAsync.mockResolvedValue({
      status: 'catalog-unavailable',
      checkedAt: 'now',
      models: [],
      testMessage: 'not-sent',
    });
    openZai();
    pasteKey();
    press();

    await screen.findByText(/lists no models/);
    expect((screen.getByLabelText('Plan key') as HTMLInputElement).value).toBe(
      '',
    );
  });

  test('a list Station hid is not called an empty one, saves nothing, and says what to enter', async () => {
    checkAsync.mockResolvedValue({
      status: 'catalog-unavailable',
      reason:
        "The provider's model list repeated the key, so Station hid it. Enter a default model to finish.",
      modelListHidden: true,
      checkedAt: 'now',
      models: [],
      testMessage: 'not-sent',
    });
    openZai();
    pasteKey();
    press();

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe(
      "The provider's model list repeated the key, so Station hid it. Enter a default model to finish. Nothing was saved.",
    );
    expect(alert.textContent).not.toMatch(/lists no models/);
    expect(saveAsync).not.toHaveBeenCalled();
  });

  test('a refusal is announced, described by its field, and focus returns to the key field', async () => {
    checkAsync.mockResolvedValue({
      status: 'failed',
      checkedAt: 'now',
      models: [],
      testMessage: 'not-sent',
    });
    openZai();
    pasteKey();
    press();

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/refused the key/);
    const field = screen.getByLabelText('Plan key');
    expect(field.getAttribute('aria-describedby')).toBe(alert.id);
    await waitFor(() => expect(document.activeElement).toBe(field));
  });

  test('an unreachable address shows its refusal under the Address field of a proxy', async () => {
    checkAsync.mockResolvedValue({
      status: 'unreachable',
      checkedAt: 'now',
      models: [],
      testMessage: 'not-sent',
    });
    renderPage();
    choose('Hub or proxy');
    fireEvent.change(screen.getByLabelText('Address'), {
      target: { value: 'http://localhost:8317/v1' },
    });
    pasteKey();
    press();

    const alert = await screen.findByRole('alert');
    const address = screen.getByLabelText('Address');
    expect(alert.textContent).toMatch(/could not reach/);
    expect(address.getAttribute('aria-describedby')).toBe(alert.id);
    expect(address.classList.contains('control--invalid')).toBe(true);
    expect(
      screen
        .getByLabelText(/^(Plan key|API key|Key)$/)
        .classList.contains('control--invalid'),
    ).toBe(false);
    // The key was emptied and the button that had focus is disabled: focus
    // follows the refusal to the field it is under.
    await waitFor(() => expect(document.activeElement).toBe(address));
  });

  test('a proxy says "it", not its category, when it lists no models', () => {
    renderPage();
    choose('Hub or proxy');
    expect(
      screen.getByText(
        /If it lists no models, the check sends one short test message, which it may charge for\./,
      ),
    ).toBeTruthy();
    expect(document.body.textContent).not.toContain('If Hub or proxy');
  });

  test('a proxy is saved with its marker, and its key may be left out', async () => {
    renderPage();
    choose('Hub or proxy');
    const button = screen.getByRole('button', {
      name: 'Check and add',
    }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(screen.getByText('Enter the address first.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Address'), {
      target: { value: 'http://localhost:8317/v1' },
    });
    // A local server may want no key: nothing here waits for one.
    expect(button.disabled).toBe(false);
    expect(screen.queryByText('Paste the key first.')).toBeNull();
    press();

    await waitFor(() => expect(saveAsync).toHaveBeenCalled());
    const config = saveAsync.mock.calls[0][0].connection.config;
    expect(config).toMatchObject({
      baseUrl: 'http://localhost:8317/v1',
      isProxy: true,
    });
    expect(config).not.toHaveProperty('apiKey');
    expect(order[0]).toBe('check');
  });

  test('a proxy with no address to read shows no list of where to find a key', () => {
    renderPage();
    choose('Hub or proxy');
    expect(screen.queryByText('Where to find the key')).toBeNull();
    expect(screen.queryByText(/Create a new key/)).toBeNull();
  });

  test('a way that is not a proxy is saved without the marker', async () => {
    openZai();
    pasteKey();
    press();
    await waitFor(() => expect(saveAsync).toHaveBeenCalled());
    expect(saveAsync.mock.calls[0][0].connection.config).not.toHaveProperty(
      'isProxy',
    );
  });
});

describe('Add provider: the verified step reads the save response', () => {
  const open = async () => {
    renderPage();
    choose('Z.AI Coding Plan');
    fireEvent.change(screen.getByLabelText('Plan key'), {
      target: { value: KEY },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Check and add' }));
  };

  test('the step takes its record from what the save returned, and never holds the key', async () => {
    saveAsync.mockResolvedValue(
      savedRecord({ id: 'from-the-response', name: 'Name from the response' }),
    );
    await open();

    await screen.findByText(/Name from the response answered/);
    fireEvent.click(screen.getByRole('button', { name: 'Open provider page' }));
    expect(navigateMock).toHaveBeenCalledWith(
      '/customize/providers/from-the-response',
    );
    expect(document.body.textContent).not.toContain(KEY);
  });

  test('a repeat check that fails is not shown as connected', async () => {
    testAsync.mockResolvedValue({ healthy: false, reason: 'HTTP 503' });
    await open();

    expect(
      await screen.findByText(
        /is saved, but Station could not confirm it afterwards/,
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/Connected\./)).toBeNull();
  });

  test('a repeat check that throws is not shown as connected either', async () => {
    testAsync.mockRejectedValue(new Error('HTTP 503'));
    await open();

    expect(
      await screen.findByText(
        /is saved, but Station could not confirm it afterwards/,
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/Connected\./)).toBeNull();
  });
});

describe('Add provider: leaving while a check runs', () => {
  test('the request is aborted and a late pass saves nothing', async () => {
    let finish: (value: unknown) => void = () => undefined;
    checkAsync.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const view = renderPage();
    choose('Z.AI Coding Plan');
    fireEvent.change(screen.getByLabelText('Plan key'), {
      target: { value: KEY },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Check and add' }));
    await waitFor(() => expect(checkAsync).toHaveBeenCalled());
    const { signal } = checkAsync.mock.calls[0][0] as { signal: AbortSignal };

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
});

describe('Add provider: a save that did not answer', () => {
  const open = () => {
    renderPage();
    choose('Z.AI Coding Plan');
    fireEvent.change(screen.getByLabelText('Plan key'), {
      target: { value: KEY },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Check and add' }));
  };

  /** The id this attempt sent, which a row found afterwards may or may not hold. */
  const sentId = () =>
    (checkAsync.mock.calls[0][0] as { connection: { id: string } }).connection
      .id;

  /**
   * A row the saved list holds under the id this attempt used: what the
   * writer stores from a submission, and no key. Whether it is this attempt's
   * is exactly what Station may not claim.
   */
  const landed = (overrides: Record<string, unknown> = {}) => {
    const { connection } = checkAsync.mock.calls[0][0] as {
      connection: {
        id: string;
        name: string;
        type: string;
        enabled: boolean;
        capabilities: string[];
        config: Record<string, unknown>;
      };
    };
    const { apiKey: _key, ...config } = connection.config;
    return savedRecord({
      id: connection.id,
      name: connection.name,
      type: connection.type,
      enabled: connection.enabled,
      capabilities: connection.capabilities,
      config,
      ...overrides,
    });
  };
  const COULDNT_CONFIRM =
    "Station couldn't confirm whether Z.AI Coding Plan was added.";
  const CHECK_PROVIDERS = "Check Providers to see if it's there.";

  /** Nothing on the page may say it is connected, checked again or unsaved. */
  const expectNotVerified = () => {
    expect(document.body.textContent).not.toMatch(/Connected|answered/);
    expect(document.body.textContent).not.toContain('Nothing was saved');
    expect(testAsync).not.toHaveBeenCalled();
    expect(order).not.toContain('test');
  };

  test('a save the Station refused before writing says nothing was saved', async () => {
    saveAsync.mockRejectedValue(
      new StationHttpError(400, 'refused', { persisted: false }),
    );
    refetchModels.mockResolvedValue({ data: [], isError: false });
    open();

    expect(await screen.findByText(/Nothing was saved\./)).toBeTruthy();
    expect(testAsync).not.toHaveBeenCalled();
  });

  test('a lost reply for a write that never shows up says Station could not confirm it, and offers the list', async () => {
    saveAsync.mockRejectedValue(new TypeError('Failed to fetch'));
    refetchModels.mockResolvedValue({ data: [], isError: false });
    open();

    const alert = await screen.findByRole('alert', undefined, {
      timeout: 6000,
    });
    expect(alert.textContent).toContain(
      `${COULDNT_CONFIRM} ${CHECK_PROVIDERS}`,
    );
    // Every read asked, none found it, and none was taken as proof of absence.
    expect(refetchModels).toHaveBeenCalledTimes(3);
    expectNotVerified();
    expect((screen.getByLabelText('Plan key') as HTMLInputElement).value).toBe(
      '',
    );
    fireEvent.click(
      within(alert).getByRole('button', { name: 'Open Providers' }),
    );
    expect(navigateMock).toHaveBeenCalledWith('/customize/providers');
  }, 10000);

  test('a lost reply for a write that did land is never shown as connected: the found row is named and linked, not checked', async () => {
    saveAsync.mockRejectedValue(new TypeError('network lost'));
    refetchModels.mockImplementation(async () => ({
      data: [landed()],
      isError: false,
    }));
    open();

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain(
      'Z.AI Coding Plan is in your providers now. Open it to check it.',
    );
    expect(alert.textContent).not.toContain(COULDNT_CONFIRM);
    // This attempt's check result and catalogue are never reused for the row.
    expectNotVerified();
    fireEvent.click(
      within(alert).getByRole('button', { name: 'Open provider page' }),
    );
    expect(navigateMock).toHaveBeenCalledWith(
      `/customize/providers/${sentId()}`,
    );
  });

  test('a lost reply for a write that commits after the first read is named by a later read', async () => {
    saveAsync.mockRejectedValue(new TypeError('Failed to fetch'));
    let reads = 0;
    // The server is still finishing the write at the first read, and has
    // committed it by the second.
    refetchModels.mockImplementation(async () => {
      reads += 1;
      return { data: reads < 2 ? [] : [landed()], isError: false };
    });
    open();

    await screen.findByText(/is in your providers now/, undefined, {
      timeout: 4000,
    });
    expect(reads).toBe(2);
    expectNotVerified();
  });

  test('a failed read does not end the re-reads: a 503 and then a read that lists the row names the row', async () => {
    saveAsync.mockRejectedValue(new TypeError('network lost'));
    let reads = 0;
    refetchModels.mockImplementation(async () => {
      reads += 1;
      return reads === 1
        ? { data: undefined, isError: true }
        : { data: [landed()], isError: false };
    });
    open();

    await screen.findByText(/is in your providers now/, undefined, {
      timeout: 4000,
    });
    expect(reads).toBe(2);
    expectNotVerified();
  });

  test('an earlier provider under the same id is named as itself, never verified as this attempt', async () => {
    saveAsync.mockRejectedValue(new TypeError('network lost'));
    refetchModels.mockImplementation(async () => ({
      data: [
        landed({
          name: 'Earlier provider',
          config: { baseUrl: 'https://earlier.example/v1' },
        }),
      ],
      isError: false,
    }));
    open();

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain(
      'Earlier provider is in your providers now. Open it to check it.',
    );
    expect(alert.textContent).not.toContain('Z.AI Coding Plan is in');
    expectNotVerified();
  });

  test('a 409 name clash is the Station refusing the save, not the provider refusing the key', async () => {
    const reason =
      "Connection 'zai' already exists; update it instead of creating it again.";
    saveAsync.mockRejectedValue(
      new StationHttpError(409, reason, { persisted: false }),
    );
    refetchModels.mockResolvedValue({ data: [], isError: false });
    open();

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe(
      `Station refused to save Z.AI Coding Plan. It said: "${reason}". Nothing was saved.`,
    );
    expect(alert.textContent).not.toContain('refused the key');
    // The refusal is final: the saved list is never read to second-guess it.
    expect(refetchModels).not.toHaveBeenCalled();
    expect(testAsync).not.toHaveBeenCalled();
  });

  test('a 409 refusal while an earlier provider holds the id never opens that provider as verified', async () => {
    saveAsync.mockRejectedValue(
      new StationHttpError(409, 'Connection already exists', {
        persisted: false,
      }),
    );
    refetchModels.mockImplementation(async () => ({
      data: [landed({ name: 'Earlier provider' })],
      isError: false,
    }));
    open();

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Station refused to save');
    expect(document.body.textContent).not.toContain('Earlier provider');
    expect(document.body.textContent).not.toMatch(/Connected|answered/);
    expect(testAsync).not.toHaveBeenCalled();
    expect(order).not.toContain('test');
  });

  test('a refusal quotes a scrubbed reason, never a path or a credential marker', async () => {
    saveAsync.mockRejectedValue(
      new StationHttpError(
        400,
        'Cannot write C:\\Users\\someone\\station\\providers.json with apiKey=sk-secretsecretsecret123',
        { persisted: false },
      ),
    );
    refetchModels.mockResolvedValue({ data: [], isError: false });
    open();

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Station refused to save');
    expect(alert.textContent).not.toContain('someone');
    expect(alert.textContent).not.toContain('providers.json');
    expect(alert.textContent).not.toContain('sk-secretsecret');
  });

  describe('through the Hub or proxy way', () => {
    const ADDRESS = 'http://localhost:8317/v1';
    const fillProxy = (key: string) => {
      fireEvent.change(screen.getByLabelText('Address'), {
        target: { value: ADDRESS },
      });
      fireEvent.change(screen.getByLabelText(/^Key$/), {
        target: { value: key },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Check and add' }));
    };
    const openProxy = () => {
      renderPage();
      choose('Hub or proxy');
      fillProxy(KEY);
    };

    test('a retry whose refusal reply is lost never shows Connected for the first attempt', async () => {
      // The first save landed and its reply was lost, and every recovery read
      // fails. The retry carries a new key under the same id, the Station
      // refuses it with a 409, and that reply is lost too. The row then listed
      // is the first attempt's, saved with the first key.
      saveAsync.mockRejectedValue(new TypeError('network lost'));
      refetchModels.mockResolvedValue({ data: undefined, isError: true });
      openProxy();

      await screen.findByText(
        /Station couldn't confirm whether Hub was added\./,
        undefined,
        { timeout: 6000 },
      );
      expect(testAsync).not.toHaveBeenCalled();

      refetchModels.mockImplementation(async () => ({
        data: [
          savedRecord({
            id: sentId(),
            name: 'Hub',
            config: {
              baseUrl: ADDRESS,
              isProxy: true,
              apiKeyConfigured: true,
            },
          }),
        ],
        isError: false,
      }));
      fillProxy('second-placeholder-key');

      await screen.findByText(/Hub is in your providers now/, undefined, {
        timeout: 6000,
      });
      expect(saveAsync).toHaveBeenCalledTimes(2);
      expect(document.body.textContent).not.toMatch(/Connected|answered/);
      expect(testAsync).not.toHaveBeenCalled();
      expect(order).not.toContain('test');
    }, 15000);

    test('a lost reply is never completed with an earlier row that lacks the proxy setting', async () => {
      saveAsync.mockRejectedValue(new TypeError('network lost'));
      refetchModels.mockImplementation(async () => ({
        data: [landed({ config: { baseUrl: ADDRESS } })],
        isError: false,
      }));
      openProxy();

      await screen.findByText(/is in your providers now/, undefined, {
        timeout: 6000,
      });
      const sent = (
        checkAsync.mock.calls[0][0] as {
          connection: { config: Record<string, unknown> };
        }
      ).connection.config;
      expect(sent.isProxy).toBe(true);
      expectNotVerified();
    }, 10000);
  });

  describe.each([
    [
      'a 4xx without the marker',
      () =>
        new StationHttpError(
          400,
          'fetch failed while validating provider settings',
        ),
    ],
    ['a gateway timeout', () => new StationHttpError(504, 'Gateway Timeout')],
    [
      'a server error after the write began',
      () => new StationHttpError(500, 'Failed to load the saved record'),
    ],
    [
      'a connection reset',
      () =>
        Object.assign(new TypeError('fetch failed'), {
          cause: Object.assign(new Error('read ECONNRESET'), {
            code: 'ECONNRESET',
          }),
        }),
    ],
  ])('%s', (_name, failure) => {
    test('is not proof either way: it reads again, never says nothing was saved, and offers the list', async () => {
      saveAsync.mockRejectedValue(failure());
      refetchModels.mockResolvedValue({ data: [], isError: false });
      open();

      const alert = await screen.findByRole('alert', undefined, {
        timeout: 6000,
      });
      expect(alert.textContent).toContain(COULDNT_CONFIRM);
      expect(refetchModels).toHaveBeenCalledTimes(3);
      expect(document.body.textContent).not.toContain(
        'Could not reach Station',
      );
      expectNotVerified();
    }, 10000);

    test('that did write is named by the re-read, never checked or shown as connected', async () => {
      saveAsync.mockRejectedValue(failure());
      refetchModels.mockImplementation(async () => ({
        data: [landed()],
        isError: false,
      }));
      open();

      await screen.findByText(/is in your providers now/);
      expectNotVerified();
    });
  });

  test('a save that cannot be reconciled does not claim either way', async () => {
    saveAsync.mockRejectedValue(new TypeError('network lost'));
    refetchModels.mockResolvedValue({ data: undefined, isError: true });
    open();

    // A failed read is retried like an empty one, then still claims neither.
    const alert = await screen.findByRole('alert', undefined, {
      timeout: 6000,
    });
    expect(alert.textContent).toContain(COULDNT_CONFIRM);
    expect(refetchModels).toHaveBeenCalledTimes(3);
    expectNotVerified();
  }, 10000);

  test('a refusal that mentions fetch is shown in its own words, never as an unreachable Station', async () => {
    saveAsync.mockRejectedValue(
      new StationHttpError(
        400,
        'fetch failed while validating provider settings',
        { persisted: false },
      ),
    );
    refetchModels.mockResolvedValue({ data: [], isError: false });
    open();

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe(
      'Station refused to save Z.AI Coding Plan. It said: "fetch failed while validating provider settings". Nothing was saved.',
    );
    expect(document.body.textContent).not.toContain('Could not reach Station');
    expect(refetchModels).not.toHaveBeenCalled();
    expect(document.body.textContent).not.toContain(
      'could not confirm whether it was added',
    );
  });

  test('a refusal stays worded as a refusal even when the saved list cannot be read', async () => {
    saveAsync.mockRejectedValue(
      new StationHttpError(409, 'A provider with that name exists', {
        persisted: false,
      }),
    );
    refetchModels.mockResolvedValue({ data: undefined, isError: true });
    open();

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Station refused to save');
    expect(document.body.textContent).not.toContain('could not confirm');
  });
});

describe('Add provider: a host that cannot check', () => {
  test('says the Station needs updating, and saves nothing', async () => {
    const { ConnectionCheckUnsupportedError } = await import(
      '@kontourai/station-sdk'
    );
    checkAsync.mockRejectedValue(new ConnectionCheckUnsupportedError());
    renderPage();
    choose('Z.AI Coding Plan');
    fireEvent.change(screen.getByLabelText('Plan key'), {
      target: { value: KEY },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Check and add' }));

    expect(
      await screen.findByText(
        /This Station needs updating before it can check a provider this way\. Nothing was saved\./,
      ),
    ).toBeTruthy();
    expect(saveAsync).not.toHaveBeenCalled();
  });
});

describe('Add provider: Ollama with more than one model', () => {
  test('offers the installed models, and checks again with the one chosen', async () => {
    const { ConnectionModelSelectionError } = await import(
      '@kontourai/station-sdk'
    );
    saveAsync.mockRejectedValueOnce(
      new (
        ConnectionModelSelectionError as unknown as new (
          message: string,
          options: unknown[],
        ) => Error
      )('Choose which installed Ollama model.', [
        { id: 'qwen3:30b', name: 'Qwen 3 30B', originalId: 'qwen3:30b' },
        { id: 'llama3.2', name: 'Llama 3.2', originalId: 'llama3.2' },
      ]),
    );
    renderPage();
    choose('Ollama');
    fireEvent.click(screen.getByRole('button', { name: 'Check and add' }));

    const choice = await screen.findByLabelText('Default model');
    expect(screen.getByRole('option', { name: /Qwen 3 30B/ })).toBeTruthy();
    expect(
      (
        screen.getByRole('button', {
          name: 'Check and add',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    fireEvent.change(choice, { target: { value: 'llama3.2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check and add' }));

    await waitFor(() => expect(saveAsync).toHaveBeenCalledTimes(2));
    expect(saveAsync.mock.calls[1][0].connection.config).toMatchObject({
      defaultModel: 'llama3.2',
    });
    expect(testAsync).toHaveBeenCalled();
  });
});

describe('Add provider: Amazon Bedrock keeps its three ways in', () => {
  const pick = () => {
    renderPage();
    choose('Amazon Bedrock');
    fireEvent.change(screen.getByLabelText('Region'), {
      target: { value: 'us-east-1' },
    });
  };

  test('the default AWS credentials need no key', async () => {
    pick();
    fireEvent.click(screen.getByRole('button', { name: 'Check and add' }));
    await waitFor(() => expect(saveAsync).toHaveBeenCalled());
    const config = saveAsync.mock.calls[0][0].connection.config;
    expect(config).toMatchObject({ region: 'us-east-1' });
    expect(config).not.toHaveProperty('authMode');
    expect(config).not.toHaveProperty('apiKey');
  });

  test('a named profile is chosen from the profiles on this computer', async () => {
    pick();
    fireEvent.change(screen.getByLabelText('Authentication'), {
      target: { value: 'profile' },
    });
    const button = screen.getByRole('button', {
      name: 'Check and add',
    }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(screen.getByText('Choose an AWS profile first.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('AWS profile'), {
      target: { value: 'work' },
    });
    fireEvent.click(button);
    await waitFor(() => expect(saveAsync).toHaveBeenCalled());
    expect(saveAsync.mock.calls[0][0].connection.config).toMatchObject({
      authMode: 'profile',
      profile: 'work',
    });
  });

  test.each([
    ['unreachable', /could not reach/],
    ['failed', /refused/],
  ] as const)(
    'a %s check with the default credentials shows its refusal under Region',
    async (status, words) => {
      checkAsync.mockResolvedValue({
        status,
        checkedAt: 'now',
        models: [],
        testMessage: 'not-sent',
      });
      pick();
      fireEvent.click(screen.getByRole('button', { name: 'Check and add' }));

      const alert = await screen.findByRole('alert');
      expect(alert.textContent).toMatch(words);
      const region = screen.getByLabelText('Region');
      expect(region.getAttribute('aria-describedby')).toBe(alert.id);
      expect(region.classList.contains('control--invalid')).toBe(true);
      expect(saveAsync).not.toHaveBeenCalled();
    },
  );

  test('a check that failed to run, with a named profile, shows its words under Region', async () => {
    checkAsync.mockRejectedValue(new Error('request failed'));
    pick();
    fireEvent.change(screen.getByLabelText('Authentication'), {
      target: { value: 'profile' },
    });
    fireEvent.change(screen.getByLabelText('AWS profile'), {
      target: { value: 'work' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Check and add' }));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/Nothing was saved\./);
    expect(
      screen.getByLabelText('Region').getAttribute('aria-describedby'),
    ).toBe(alert.id);
  });

  test('a Bedrock API key is asked for, checked and never echoed', async () => {
    pick();
    fireEvent.change(screen.getByLabelText('Authentication'), {
      target: { value: 'api-key' },
    });
    expect(screen.getByText('Paste the key first.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Bedrock API key'), {
      target: { value: KEY },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Check and add' }));
    await waitFor(() => expect(saveAsync).toHaveBeenCalled());
    expect(checkAsync.mock.calls[0][0].connection.config).toMatchObject({
      authMode: 'api-key',
      apiKey: KEY,
    });
    expect(document.body.textContent).not.toContain(KEY);
  });
});

describe('Add provider: custom endpoint (customize-10)', () => {
  const open = (way = 'Hub or proxy') => {
    renderPage();
    // The custom endpoint is its own exit, below the catalogue.
    choose(way === 'Custom endpoint' ? 'Add a custom endpoint' : way);
  };
  const press = () =>
    fireEvent.click(screen.getByRole('button', { name: 'Check and add' }));

  test('1: an empty address is refused where it is typed, and the button waits with the reason beside it', () => {
    open();
    const address = screen.getByLabelText('Address');
    const button = screen.getByRole('button', {
      name: 'Check and add',
    }) as HTMLButtonElement;

    // Before the person has been in the field nothing shouts at them.
    expect(screen.queryByText(/Add the server's address/)).toBeNull();
    fireEvent.focus(address);
    fireEvent.blur(address);

    const refusal = screen.getByText(
      "Add the server's address. It starts with http:// or https://.",
    );
    expect(address.getAttribute('aria-describedby')).toBe(refusal.id);
    expect(address.classList.contains('control--invalid')).toBe(true);
    expect(button.disabled).toBe(true);
    expect(screen.getByText('Enter the address first.')).toBeTruthy();

    fireEvent.change(address, { target: { value: 'http://localhost:8317' } });
    expect(screen.queryByText(/Add the server's address/)).toBeNull();
    expect(screen.queryByText('Enter the address first.')).toBeNull();
    expect(button.disabled).toBe(false);
  });

  test('1: an empty address is never sent to be checked', () => {
    open('Custom endpoint');
    fireEvent.submit(
      screen.getByLabelText('Address').closest('form') as Element,
    );

    expect(checkAsync).not.toHaveBeenCalled();
    expect(
      screen.getByText(/Add the server's address\. It starts with http/),
    ).toBeTruthy();
  });

  test('2: the format sits behind Advanced and defaults to detecting it', async () => {
    open();
    expect(screen.queryByText('What the server speaks')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Advanced' }));

    const group = screen.getByRole('group', { name: 'What the server speaks' });
    const detect = within(group).getByRole('radio', {
      name: /Detect when I check/,
    }) as HTMLInputElement;
    expect(detect.checked).toBe(true);
    expect(
      within(group).getByText(
        'Station asks the server which formats it answers.',
      ),
    ).toBeTruthy();
    expect(
      within(group).getByText(
        "Works for Station's own engine and, with Responses support, Codex.",
      ),
    ).toBeTruthy();
    expect(
      within(group).getByText('Needed to route Claude Code through it.'),
    ).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Address'), {
      target: { value: 'http://localhost:8317' },
    });
    press();
    await waitFor(() => expect(checkAsync).toHaveBeenCalled());
    expect(checkAsync.mock.calls[0][0].connection.config.apiFormat).toBe(
      'detect',
    );
  });

  test('2: a format the person names is the one that is checked and saved', async () => {
    open('Custom endpoint');
    fireEvent.click(screen.getByRole('button', { name: 'Advanced' }));
    fireEvent.click(screen.getByRole('radio', { name: /Anthropic format/ }));
    fireEvent.change(screen.getByLabelText('Address'), {
      target: { value: 'http://localhost:8317' },
    });
    press();

    await waitFor(() => expect(saveAsync).toHaveBeenCalled());
    expect(checkAsync.mock.calls[0][0].connection.config.apiFormat).toBe(
      'anthropic',
    );
    expect(saveAsync.mock.calls[0][0].connection.config.apiFormat).toBe(
      'anthropic',
    );
  });

  test('2: a service preset never asks which format it speaks', () => {
    renderPage();
    choose('Z.AI Coding Plan');
    fireEvent.click(screen.getByRole('button', { name: 'Advanced' }));
    expect(screen.queryByText('What the server speaks')).toBeNull();
    expect(checkAsync).not.toHaveBeenCalled();
  });

  test('the Key hint distinguishes a keyless Station address from engine routing', () => {
    open();
    const key = screen.getByLabelText('Key');
    const hint = screen.getByText(
      'Station can use an address without a key. Claude Code and Codex can only be routed through one that has a key.',
    );
    expect(key.getAttribute('aria-describedby')?.split(' ')).toContain(hint.id);
    expect(hint.closest('.field')?.contains(key)).toBe(true);
    expect(checkAsync).not.toHaveBeenCalled();
  });

  test('D6: the format group is titled like a field, with the kit label class', () => {
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Advanced' }));
    const legend = screen.getByText('What the server speaks');
    expect(legend.tagName).toBe('LEGEND');
    expect(legend.classList.contains('field__label')).toBe(true);
  });

  test('4: every example value starts with "e.g."', () => {
    open();
    expect(screen.getByLabelText('Name').getAttribute('placeholder')).toBe(
      'e.g. CLIProxy',
    );
    expect(screen.getByLabelText('Address').getAttribute('placeholder')).toBe(
      'e.g. http://localhost:8317',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Advanced' }));
    expect(
      screen.getByLabelText('Default model').getAttribute('placeholder'),
    ).toBe('e.g. glm-5.3');
  });

  test('the second step is named for both fields it asks', () => {
    open();
    expect(screen.getByLabelText('2. Address and key')).toBeTruthy();
  });

  test('a second hub nobody named gets a name of its own', async () => {
    renderPage([
      { id: 'a', type: 'openai-compat', name: 'hub', config: {} },
      { id: 'b', type: 'openai-compat', name: 'Hub 2', config: {} },
    ]);
    choose('Hub or proxy');
    fireEvent.change(screen.getByLabelText('Address'), {
      target: { value: 'http://localhost:4000' },
    });
    press();
    await waitFor(() => expect(saveAsync).toHaveBeenCalled());
    const { connection } = saveAsync.mock.calls[0][0];
    expect(connection.name).toBe('Hub 3');
    expect(['a', 'b']).not.toContain(connection.id);
  });

  test('the name is asked first, and an empty one falls back to what the way is called', async () => {
    open('Custom endpoint');
    const fields = screen
      .getAllByRole('textbox')
      .map((field) => field.getAttribute('placeholder'));
    expect(fields.slice(0, 2)).toEqual([
      'e.g. Team gateway',
      'e.g. http://localhost:8317',
    ]);
    fireEvent.change(screen.getByLabelText('Address'), {
      target: { value: 'http://localhost:8317' },
    });
    press();
    await waitFor(() => expect(saveAsync).toHaveBeenCalled());
    expect(saveAsync.mock.calls[0][0].connection.name).toBe('Custom endpoint');
  });
});

describe('Add provider: what the format check found, once saved', () => {
  const engine = (type: string, name: string) => ({
    id: type,
    kind: 'agent',
    type,
    name,
    enabled: true,
    config: {},
  });
  /** Adds an address by the way named, as the check (and the Station) answered it. */
  async function addAddress(
    /** `undefined` when the link already opened it. */
    way: 'Hub or proxy' | 'Custom endpoint' | undefined,
    formats?: Record<string, string>,
    saved: Record<string, unknown> = {},
    given: { engines?: unknown[]; record?: Record<string, unknown> } = {},
    atAddress?: () => void,
  ) {
    state.engines = given.engines ?? [
      engine('claude', 'Claude Code'),
      engine('codex', 'Codex'),
    ];
    checkAsync.mockResolvedValue({
      status: 'passed',
      checkedAt: 'now',
      models: [
        { id: 'claude-sonnet-4-5', name: 'claude-sonnet-4-5' },
        { id: 'gpt-5', name: 'gpt-5' },
      ],
      testMessage: 'not-sent',
      ...(formats ? { formats } : {}),
    });
    const record = savedRecord({
      name: 'CLIProxy',
      readinessEvidence: {
        evidenceVersion: 1,
        level: 'prerequisite-ready',
        observedAt: '2026-12-01T10:00:00Z',
        freshness: 'fresh',
        summary: '',
        smoke: { status: 'not-tested', freshness: 'unknown', turnLimit: 1 },
        check: { status: 'passed', formats },
      },
      config: {
        baseUrl: 'http://localhost:8317',
        apiKeyConfigured: true,
        ...saved,
      },
      ...given.record,
    });
    saveAsync.mockResolvedValue(record);
    const view = renderPage();
    if (way) choose(way === 'Custom endpoint' ? 'Add a custom endpoint' : way);
    atAddress?.();
    fireEvent.change(screen.getByLabelText('Address'), {
      target: { value: 'http://localhost:8317' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Check and add' }));
    await screen.findByRole('heading', { name: /Connected\.|is saved, but/ });
    view.rerender(<AddProviderPage saved={[record]} detected={{}} />);
    return view;
  }
  const rowOf = (name: string) =>
    screen.getByText(name).closest('.page-row') as HTMLElement;
  const all = {
    'openai-chat': 'answers',
    'openai-responses': 'unknown',
  };

  test('a custom endpoint that answers Anthropic format offers Claude Code its route, as the proxy page does', async () => {
    // A custom endpoint is saved without the proxy marker: it is the format the
    // check found, not the marker, that says what can use it.
    await addAddress(
      'Custom endpoint',
      { ...all, 'anthropic-messages': 'answers' },
      { apiFormat: 'detect' },
    );
    const row = rowOf('Claude Code');
    expect(within(row).getByText('Format supported')).toBeTruthy();
    expect(within(row).queryByText('Not offered')).toBeNull();
    expect(
      within(row).getByRole('button', { name: 'Route Claude Code here' }),
    ).toBeTruthy();
  });

  test('the same step lists Codex too, with the format it needs', async () => {
    await addAddress(
      'Custom endpoint',
      {
        'openai-chat': 'answers',
        'openai-responses': 'answers',
        'anthropic-messages': 'does-not-answer',
      },
      { apiFormat: 'detect' },
    );
    const codex = rowOf('Codex');
    expect(within(codex).getByText('Format supported')).toBeTruthy();
    expect(codex.textContent).toContain('Needs OpenAI Responses format');
    expect(
      within(codex).getByRole('button', { name: 'Route Codex here' }),
    ).toBeTruthy();
    const claude = rowOf('Claude Code');
    expect(within(claude).getByText("Doesn't answer")).toBeTruthy();
    expect(claude.textContent).toContain(
      "Station doesn't translate between formats.",
    );
    expect(within(claude).queryByRole('button')).toBeNull();
    expect(within(rowOf('OpenCode')).getByText('Not offered')).toBeTruthy();
  });

  test('a proxy gets the same rows', async () => {
    await addAddress(
      'Hub or proxy',
      { ...all, 'anthropic-messages': 'answers' },
      { isProxy: true },
    );
    expect(
      within(rowOf('Claude Code')).getByRole('button', {
        name: 'Route Claude Code here',
      }),
    ).toBeTruthy();
  });

  test('a check that could not tell claims neither', async () => {
    await addAddress(
      'Custom endpoint',
      { ...all, 'anthropic-messages': 'unknown' },
      { apiFormat: 'detect' },
    );
    const row = rowOf('Claude Code');
    expect(within(row).getByText("Couldn't confirm")).toBeTruthy();
    expect(within(row).queryByRole('button')).toBeNull();
    expect(row.textContent).not.toContain('does not answer');
  });

  test('an address with no key is never offered a route, whatever it answers', async () => {
    await addAddress(
      'Custom endpoint',
      { ...all, 'anthropic-messages': 'answers' },
      { apiFormat: 'detect', apiKeyConfigured: false },
    );
    const row = rowOf('Claude Code');
    expect(within(row).queryByRole('button')).toBeNull();
    expect(within(row).queryByText('Format supported')).toBeNull();
    expect(within(row).getByText('Needs a key')).toBeTruthy();
    expect(
      within(row).getByRole('link', { name: 'Add a key' }).getAttribute('href'),
    ).toBe('/customize/providers/saved-id');
  });

  test.each([
    ['failed', 'The hub timed out.'],
    ['unknown', 'Station received no result for the check after saving.'],
  ])(
    'a %s recheck gives one recovery action and no routes',
    async (state, reason) => {
      if (state === 'failed')
        testAsync.mockResolvedValue({
          healthy: false,
          reason: 'The hub timed out.',
        });
      else testAsync.mockRejectedValue(new Error('Disconnected'));
      await addAddress(
        'Hub or proxy',
        { ...all, 'anthropic-messages': 'answers' },
        { isProxy: true },
      );
      expect(screen.getByRole('alert').textContent).toContain(reason);
      expect(
        screen.queryByRole('region', { name: 'What can use it' }),
      ).toBeNull();
      expect(screen.queryByRole('button', { name: /^Route / })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Open provider' }));
      expect(navigateMock).toHaveBeenCalledWith(
        '/customize/providers/saved-id',
      );
      expect(routeMutate).not.toHaveBeenCalled();
    },
  );

  test('a disabled hub has one recovery action even if its check passed', async () => {
    await addAddress(
      'Hub or proxy',
      { ...all, 'anthropic-messages': 'answers' },
      { isProxy: true },
      { record: { enabled: false } },
    );
    expect(screen.getByRole('alert').textContent).toContain(
      'CLIProxy is turned off.',
    );
    expect(screen.queryByText(/Connected\./)).toBeNull();
    expect(screen.queryByRole('button', { name: /^Route / })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Open provider' }));
    expect(navigateMock).toHaveBeenCalledWith('/customize/providers/saved-id');
    expect(routeMutate).not.toHaveBeenCalled();
  });

  test.each([
    {
      when: 'the engine is not on this Station',
      engines: [],
      chip: 'Not added',
      words: "Claude Code isn't added to this Station.",
    },
    {
      when: 'the engine is turned off',
      engines: [{ ...engine('claude', 'Claude Code'), enabled: false }],
      chip: 'Turned off',
      words: 'Claude Code is turned off.',
    },
  ])(
    'an address that answers is not offered to Claude Code when $when',
    async ({ engines, chip, words }) => {
      await addAddress(
        'Hub or proxy',
        { ...all, 'anthropic-messages': 'answers' },
        { isProxy: true },
        { engines },
      );
      const row = rowOf('Claude Code');
      expect(within(row).getByText(chip)).toBeTruthy();
      expect(row.textContent).toContain(words);
      expect(within(row).queryByText('Format supported')).toBeNull();
      expect(
        screen.queryByRole('button', { name: 'Route Claude Code here' }),
      ).toBeNull();
      expect(routeMutate).not.toHaveBeenCalled();
    },
  );

  test.each(['removed', 'key replaced'] as const)(
    'a pending route closes when its saved evidence disappears (%s)',
    async (change) => {
      const view = await addAddress(
        'Hub or proxy',
        { ...all, 'anthropic-messages': 'answers' },
        { isProxy: true },
      );
      fireEvent.click(
        screen.getByRole('button', { name: 'Route Claude Code here' }),
      );
      expect(screen.getByRole('dialog')).toBeTruthy();
      const replaced = savedRecord({
        name: 'CLIProxy',
        config: {
          baseUrl: 'http://localhost:8317',
          isProxy: true,
          apiKeyConfigured: true,
        },
        readinessEvidence: { check: { status: 'passed' } },
      });
      view.rerender(
        <AddProviderPage
          saved={change === 'removed' ? [] : [replaced]}
          detected={{}}
        />,
      );
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(screen.queryByRole('button', { name: /^Route / })).toBeNull();
      expect(screen.getByRole('alert').textContent).toContain(
        'check the saved address and its formats again',
      );
      expect(document.body.textContent).not.toMatch(
        /claude-sonnet-4-5|gpt-5|Connected\./,
      );
      expect(routeMutate).not.toHaveBeenCalled();
    },
  );

  test('a route names what it clears, saves nothing when cancelled, and says so when it is done', async () => {
    const custom = {
      ...engine('claude', 'Claude Code'),
      config: { envConfigured: ['TOKEN'], defaultModel: 'sonnet' },
    };
    await addAddress(
      'Hub or proxy',
      { ...all, 'anthropic-messages': 'answers' },
      { isProxy: true },
      { engines: [custom] },
    );
    const ask = () =>
      fireEvent.click(
        within(rowOf('Claude Code')).getByRole('button', {
          name: 'Route Claude Code here',
        }),
      );
    ask();
    const dialog = screen.getByRole('dialog');
    expect(dialog.textContent).toContain('Route Claude Code through CLIProxy?');
    expect(dialog.textContent).toContain(
      "It also clears Claude Code's saved environment variables and default model.",
    );
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(routeMutate).not.toHaveBeenCalled();

    ask();
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', {
        name: 'Route Claude Code here',
      }),
    );
    expect(routeMutate).toHaveBeenCalledTimes(1);
    expect(routeMutate.mock.calls[0][0].connection.config).toEqual({
      proxyConnectionId: 'saved-id',
    });
  });

  test('the engine whose page sent the person here stays the one this is for', async () => {
    window.history.replaceState(
      {},
      '',
      '/customize/providers/new?service=proxy&engine=codex',
    );
    await addAddress(
      undefined,
      {
        'openai-chat': 'answers',
        'openai-responses': 'answers',
        'anthropic-messages': 'answers',
      },
      { isProxy: true },
      {},
      () => expect(screen.getByText(/^For Codex\. /)).toBeTruthy(),
    );
    const routes = screen
      .getAllByRole('button', { name: /^Route .* here$/ })
      .map((button) => button.textContent);
    expect(routes).toEqual(['Route Codex here', 'Route Claude Code here']);
    const first = screen.getByRole('button', { name: 'Route Codex here' });
    expect(first.classList.contains('button--primary')).toBe(true);
    expect(
      first.compareDocumentPosition(rowOf("Station's own engine")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    // Nothing is attached by having come from there.
    expect(routeMutate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Back to Codex' }));
    expect(navigateMock).toHaveBeenCalledWith('/customize/engines/codex');
  });

  test('two saved engines of one type each have a row, and only the chosen one is changed', async () => {
    await addAddress(
      'Hub or proxy',
      { ...all, 'anthropic-messages': 'answers' },
      { isProxy: true },
      {
        engines: [
          engine('claude', 'Claude Code'),
          { ...engine('claude', 'Claude Code (work)'), id: 'claude-work' },
        ],
      },
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Route Claude Code (work) here' }),
    );
    const dialog = screen.getByRole('dialog');
    expect(dialog.textContent).toContain(
      'Route Claude Code (work) through CLIProxy?',
    );
    fireEvent.click(
      within(dialog).getByRole('button', {
        name: 'Route Claude Code (work) here',
      }),
    );
    expect(routeMutate).toHaveBeenCalledTimes(1);
    expect(routeMutate.mock.calls[0][0].connection.id).toBe('claude-work');
  });

  test('a service preset keeps its two plain rows', async () => {
    state.engines = [engine('claude', 'Claude Code')];
    renderPage();
    choose('Z.AI Coding Plan');
    fireEvent.change(screen.getByLabelText(/^(Plan key|API key|Key)$/), {
      target: { value: KEY },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Check and add' }));
    await screen.findByRole('heading', { name: /Connected./ });
    const claude = rowOf('Claude Code');
    expect(within(claude).getByText('Not offered')).toBeTruthy();
    expect(claude.textContent).toContain(
      "Claude Code needs a provider that answers in Anthropic's format, through a proxy.",
    );
    expect(screen.queryByText('Codex')).toBeNull();
  });
});
