/**
 * @vitest-environment jsdom
 *
 * Add a provider: choose a service, add its key, check it, then use it.
 * Nothing is saved until the check passes.
 */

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
const { navigateMock } = vi.hoisted(() => ({ navigateMock: vi.fn() }));
const state: { signedIn: string[] } = { signedIn: [] };

vi.mock('@kontourai/station-sdk', () => ({
  useEngineConnectionsQuery: () => ({ data: [] }),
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
vi.mock('../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => ({
    apiBase: 'http://station.test',
    authorityKey: 'test',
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

import { AddProviderPage } from '../views/providers/AddProviderPage';

const KEY = 'placeholder-key-not-real';

function renderPage(
  saved: Array<{
    id: string;
    type: string;
    config: Record<string, unknown>;
  }> = [],
) {
  return render(
    <AddProviderPage
      saved={saved as never}
      detected={{ ollama: false, bedrock: false }}
    />,
  );
}

function choose(name: string) {
  fireEvent.click(screen.getByRole('button', { name }));
}

beforeEach(() => {
  order.length = 0;
  navigateMock.mockReset();
  checkAsync.mockReset();
  saveAsync.mockReset();
  testAsync.mockReset();
  state.signedIn = [];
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
  });
  testAsync.mockImplementation(async () => {
    order.push('test');
  });
});

describe('Add provider: pick a service', () => {
  test('ways are grouped by service, with one search box and the long tail folded', () => {
    renderPage();

    expect(screen.getAllByRole('searchbox')).toHaveLength(1);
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
    expect(within(own).getByText('Added')).toBeTruthy();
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

    expect(screen.getByText('Added · 2 accounts')).toBeTruthy();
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

  test('a service found on this computer opens at its check', () => {
    window.history.replaceState(
      {},
      '',
      '/customize/providers/new?service=ollama',
    );
    renderPage();
    expect(screen.getByRole('button', { name: 'Check and add' })).toBeTruthy();
  });
});

describe('Add provider: check first, save after', () => {
  function openZai() {
    renderPage();
    choose('Z.AI Coding Plan');
  }
  const pasteKey = () =>
    fireEvent.change(screen.getByLabelText('API key'), {
      target: { value: KEY },
    });
  const press = () =>
    fireEvent.click(screen.getByRole('button', { name: 'Check and add' }));

  test('the key step says where to find the key and keeps address and model behind Advanced', () => {
    openZai();

    expect(screen.getByText(/Create a new key/)).toBeTruthy();
    expect(
      screen.getByText(/Nothing is saved until the key works/),
    ).toBeTruthy();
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

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Z.AI Coding Plan refused the key');
    expect(alert.textContent).toContain(
      'a Coding Plan key, not a pay-per-use API key',
    );
    expect(alert.textContent).toContain('Nothing was saved');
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
    expect(checkAsync.mock.calls[0][0]).toMatchObject({
      type: 'openai-compat',
      config: {
        baseUrl: 'https://api.z.ai/api/coding/paas/v4',
        apiKey: KEY,
      },
    });
    expect(saveAsync.mock.calls[0][0]).toMatchObject({ isNew: true });
    expect(screen.getByText(/GLM 5\.3 and GLM 5\.3 Air\./)).toBeTruthy();
    // A test message is claimed only when one was sent.
    expect(screen.queryByText(/test message was sent/)).toBeNull();
    // Use it for: Station's engine, with the engines that cannot take it saying why.
    expect(screen.getByText("Station's own engine")).toBeTruthy();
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
    expect((await screen.findByRole('alert')).textContent).toContain(
      'could not reach',
    );
    expect(saveAsync).not.toHaveBeenCalled();
  });

  test('a proxy is saved with its marker, and the key is required', async () => {
    renderPage();
    choose('Proxy or gateway');
    const button = screen.getByRole('button', {
      name: 'Check and add',
    }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(screen.getByText('Enter the address first.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Address'), {
      target: { value: 'http://localhost:8317/v1' },
    });
    expect(screen.getByText('Paste the key first.')).toBeTruthy();
    pasteKey();
    press();

    await waitFor(() => expect(saveAsync).toHaveBeenCalled());
    expect(saveAsync.mock.calls[0][0].connection.config).toMatchObject({
      baseUrl: 'http://localhost:8317/v1',
      isProxy: true,
    });
    expect(order[0]).toBe('check');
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
