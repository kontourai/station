/** @vitest-environment jsdom */
import type {
  AccountPreferencesPatch,
  AccountPreferencesView,
} from '@kontourai/station-contracts/account-preferences';
import { StationHttpError } from '@kontourai/station-sdk/client';
import {
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from '@tanstack/react-query';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { memo, useState } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { Toggle } from '../../components/Toggle';
import { useQueryCacheReconnectSync } from '../../hooks/useQueryCacheReconnectSync';
import { deviceSettingsStore } from '../../lib/device-settings-store';
import {
  readModelPickerPreferences,
  updateModelPickerPreferences,
} from '../../settings/modelPickerPreferences';
import { AccountPreferencesSection } from '../../views/settings/AccountPreferencesSection';
import { resetAboutYouWritesForTests } from '../../views/settings/about-you-writes';
import { SettingsPageRow } from '../../views/settings/SettingsPageRow';
import { settingsRow } from '../../views/settings/settings-catalog';
import { useAccountPreferences } from '../AccountPreferencesContext';
import { AccountPreferencesProvider } from '../AccountPreferencesProvider';
import { activeChatsStore } from '../active-chats-store';
import {
  useDeviceSettings,
  useDeviceSettingsActions,
} from '../DeviceSettingsContext';
import { toastStore } from '../ToastContext';

const fixture = vi.hoisted(() => ({
  namespace: 'person-a' as string | null,
  status: undefined as 'verified' | 'unverified' | 'unavailable' | undefined,
  refused: false,
  get: vi.fn<(...args: unknown[]) => Promise<AccountPreferencesView>>(),
  patch: vi.fn<(...args: unknown[]) => Promise<AccountPreferencesView>>(),
  // The shape the real scope has: About you reads Station's config through it.
  scope: {
    isCurrent: () => true,
    apiBase: 'https://station.test',
    authorityKey: 'session-a',
  },
  /** What `GET /config/app` answers: the Station-wide read About you makes. */
  configRead: 'ok' as 'ok' | 'refused',
}));
// Lets a test hold back the code that finds out how a save ended.
const settleCode = vi.hoisted(() => ({
  held: undefined as Promise<void> | undefined,
}));
vi.mock(
  '../../lib/confirmed-writes/settle-account-preference',
  async (original) => {
    const module =
      await original<
        typeof import('../../lib/confirmed-writes/settle-account-preference')
      >();
    return {
      settleAccountPreference: async (
        options: Parameters<typeof module.settleAccountPreference>[0],
      ) => {
        await settleCode.held;
        return module.settleAccountPreference(options);
      },
    };
  },
);
vi.mock('@kontourai/station-sdk/client', async (original) => ({
  ...(await original<typeof import('@kontourai/station-sdk/client')>()),
  getAccountPreferences: (...args: unknown[]) => fixture.get(...args),
  patchAccountPreferences: (...args: unknown[]) => fixture.patch(...args),
}));
// About you sits in this section and reads Station's own config (`GET
// /config/app`), a different request from the account preferences read. It
// answers on its own here, so an account-preferences failure is the only alert
// unless a test sets `configRead` to refused.
vi.mock('@kontourai/station-sdk', async (original) => {
  const actual = await original<typeof import('@kontourai/station-sdk')>();
  return {
    ...actual,
    getJson: (url: string, ...rest: unknown[]) =>
      url.endsWith('/config/app')
        ? Promise.resolve(
            new Response(
              JSON.stringify(
                fixture.configRead === 'ok'
                  ? { success: true, data: {} }
                  : { success: false, error: 'unavailable' },
              ),
              { status: fixture.configRead === 'ok' ? 200 : 503 },
            ),
          )
        : (actual.getJson as (...args: unknown[]) => Promise<Response>)(
            url,
            ...rest,
          ),
  };
});
vi.mock('../ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: 'https://station.test' }),
  useHostRequestAuthorityScope: () => fixture.scope,
}));
vi.mock('@kontourai/station-connect', async (original) => ({
  ...(await original<typeof import('@kontourai/station-connect')>()),
  useConnections: () => ({ activeConnection: null }),
  useConnectionStatus: () => ({
    status: 'connected',
    checking: false,
    reason: null,
    blocked: false,
    recheck: vi.fn(),
  }),
}));
vi.mock('../AuthorityPersistenceContext', () => ({
  useAuthorityPersistence: () => ({
    status: fixture.status ?? (fixture.namespace ? 'verified' : 'unverified'),
    refused: fixture.refused,
    namespace: fixture.namespace,
    observation: {
      principal: { kind: 'human', id: `human:fixture:${fixture.namespace}` },
    },
  }),
}));

function Probe() {
  const settings = useDeviceSettings();
  const { setDeviceSetting } = useDeviceSettingsActions();
  return (
    <>
      <output aria-label="Current theme">{settings.theme}</output>
      <button type="button" onClick={() => setDeviceSetting('theme', 'light')}>
        Choose light
      </button>
      <AccountPreferencesSection />
      <SettingsPageRow {...settingsRow('theme')} control={null} />
      <SettingsPageRow
        {...settingsRow('smooth-answer-reveal')}
        control={null}
      />
      <SettingsPageRow
        {...settingsRow('chat-dock-auto-hide')}
        control={
          <Toggle
            label="Auto-hide chat dock"
            checked={settings.chatDockAutoHide}
            onChange={(enabled) =>
              setDeviceSetting('chatDockAutoHide', enabled)
            }
          />
        }
      />
    </>
  );
}
function ReconnectingSection() {
  useQueryCacheReconnectSync();
  return <AccountPreferencesSection />;
}

function tree(client: QueryClient) {
  return (
    <QueryClientProvider client={client}>
      <AccountPreferencesProvider>
        <Probe />
      </AccountPreferencesProvider>
    </QueryClientProvider>
  );
}
const clients: QueryClient[] = [];
beforeEach(() => {
  localStorage.clear();
  deviceSettingsStore.reloadFromStorage();
  fixture.namespace = 'person-a';
  fixture.status = undefined;
  fixture.refused = false;
  fixture.get
    .mockReset()
    .mockResolvedValue({ schemaVersion: 1, values: { theme: 'dark' } });
  fixture.patch.mockReset();
  fixture.configRead = 'ok';
  // About you keeps one owner per Station and session: start each test clean.
  resetAboutYouWritesForTests();
});
afterEach(() => {
  onlineManager.setOnline(true);
  for (const client of clients.splice(0)) client.clear();
});
function client() {
  const result = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  clients.push(result);
  return result;
}

test('the first saved answer choice moves to the person once, including a previous estimates opt-out', async () => {
  deviceSettingsStore.importEnvelope({
    version: 3,
    values: {
      replySignature: { model: false, time: true },
      showEstimatedCosts: false,
    },
  });
  const replySignature = { model: false, time: true, estimates: false };
  fixture.patch.mockResolvedValueOnce({
    schemaVersion: 1,
    values: { replySignature },
  });
  const view = render(tree(client()));
  await waitFor(() => expect(fixture.patch).toHaveBeenCalledTimes(1));
  expect(fixture.patch.mock.calls[0]?.[1]).toEqual({ replySignature });
  expect(fixture.patch.mock.calls[0]?.[3]).toBe(true);
  await waitFor(() =>
    expect(
      deviceSettingsStore.getEnvelope().values.replySignature,
    ).toBeUndefined(),
  );
  expect(deviceSettingsStore.get('replySignature')).toEqual(replySignature);
  view.unmount();
});

test('an automatic import that is refused says nothing, keeps the choice here and does not hide a later failure', async () => {
  const toast = vi.spyOn(toastStore, 'show');
  const replySignature = { model: false, time: true };
  deviceSettingsStore.merge({ replySignature });
  fixture.patch.mockRejectedValueOnce(new StationHttpError(422));
  const view = render(tree(client()));
  await waitFor(() => expect(fixture.patch).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(fixture.get.mock.calls.length).toBeGreaterThan(1));
  await screen.findByText(
    'Your devices share these preferences on this Station.',
  );
  expect(screen.queryByText(/isn’t saved/)).toBeNull();
  expect(toast).not.toHaveBeenCalled();
  expect(deviceSettingsStore.getEnvelope().values.replySignature).toEqual(
    replySignature,
  );
  expect(fixture.patch).toHaveBeenCalledTimes(1);

  // One the person makes is told as always.
  fixture.patch.mockRejectedValueOnce(new StationHttpError(422));
  fireEvent.click(screen.getByRole('button', { name: 'Choose light' }));
  await waitFor(() => expect(toast).toHaveBeenCalled());
  toast.mockRestore();
  view.unmount();
});

test('a real preference control saves account scope and preserves device storage; failure keeps the saved value', async () => {
  fixture.get.mockResolvedValueOnce({
    schemaVersion: 1,
    values: { theme: 'dark' },
    revision: 'initial',
  });
  const qc = client();
  const view = render(tree(qc));
  await screen.findByRole('button', { name: 'Choose light' });
  const local = localStorage.getItem('station-device-settings-v1');
  fixture.patch.mockResolvedValueOnce({
    schemaVersion: 1,
    values: { theme: 'light' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Choose light' }));
  await waitFor(() =>
    expect(screen.getByLabelText('Current theme').textContent).toBe('light'),
  );
  expect(fixture.patch.mock.calls[0]?.[1]).toEqual({ theme: 'light' });
  expect(fixture.patch.mock.calls[0]?.[2]).not.toHaveProperty('headers');
  expect(localStorage.getItem('station-device-settings-v1')).toBe(local);
  fixture.patch.mockRejectedValueOnce(new StationHttpError(403));
  fixture.get.mockResolvedValue({
    schemaVersion: 1,
    values: { theme: 'light' },
  });
  fireEvent.change(screen.getByLabelText('New Codex chats approval mode'), {
    target: { value: 'auto' },
  });
  await screen.findByText('This choice isn’t saved.');
  expect(
    (
      screen.getByLabelText(
        'New Codex chats approval mode',
      ) as HTMLSelectElement
    ).value,
  ).toBe('connection-default');
  expect(screen.getByLabelText('Current theme').textContent).toBe('light');
  view.unmount();
});

test('a choice is sent at once, without waiting for the code that settles it', async () => {
  const view = render(tree(client()));
  await screen.findByRole('button', { name: 'Choose light' });
  let arrived = () => {};
  settleCode.held = new Promise<void>((resolve) => {
    arrived = resolve;
  });
  try {
    fixture.patch.mockResolvedValueOnce({
      schemaVersion: 1,
      values: { theme: 'light' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Choose light' }));
    await waitFor(() => expect(fixture.patch).toHaveBeenCalledTimes(1));
    arrived();
    await waitFor(() =>
      expect(screen.getByLabelText('Current theme').textContent).toBe('light'),
    );
    // The answer to that one is used: nothing is sent a second time.
    expect(fixture.patch).toHaveBeenCalledTimes(1);
  } finally {
    arrived();
    settleCode.held = undefined;
    view.unmount();
  }
});

const accountReaderRenders = { count: 0 };
const AccountReader = memo(function AccountReader() {
  accountReaderRenders.count++;
  return (
    <output aria-label="Preference status">
      {useAccountPreferences().status}
    </output>
  );
});

test('a provider render that changes no preference state re-renders no reader', async () => {
  const qc = client();
  const mounted = () => (
    <QueryClientProvider client={qc}>
      <AccountPreferencesProvider>
        <AccountReader />
      </AccountPreferencesProvider>
    </QueryClientProvider>
  );
  accountReaderRenders.count = 0;
  const view = render(mounted());
  await waitFor(() =>
    expect(screen.getByLabelText('Preference status').textContent).toBe(
      'account',
    ),
  );
  const settled = accountReaderRenders.count;
  // The provider re-renders with its parent; its value has not changed.
  view.rerender(mounted());
  view.rerender(mounted());
  expect(accountReaderRenders.count).toBe(settled);
  view.unmount();
});

test('a reachable Station can load preferences while the device reports offline', async () => {
  onlineManager.setOnline(false);
  const view = render(tree(client()));
  try {
    expect((await screen.findByLabelText('Current theme')).textContent).toBe(
      'dark',
    );
    expect(fixture.patch).not.toHaveBeenCalled();
  } finally {
    view.unmount();
  }
});

test('trying again cancels a stalled first read and opens with the new preferences', async () => {
  let first: AbortSignal | undefined;
  fixture.get.mockImplementationOnce((_base, options) => {
    first = (options as { signal: AbortSignal }).signal;
    return new Promise(() => {});
  });
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  const view = render(tree(client()));
  try {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6500);
    });
    vi.useRealTimers();
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    expect(first?.aborted).toBe(true);
    expect((await screen.findByLabelText('Current theme')).textContent).toBe(
      'dark',
    );
    expect(fixture.patch).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
    view.unmount();
  }
});

test('an initial preference read failure explains loading and retries without writing choices', async () => {
  fixture.get.mockRejectedValueOnce(new Error('Preferences unavailable'));
  const deviceRecord = localStorage.getItem('station-device-settings-v1');
  const view = render(tree(client()));
  try {
    const failure = await screen.findByRole('alert');
    expect(failure.textContent).not.toContain('Couldn’t confirm the save.');
    expect(
      screen.getByLabelText('New Codex chats approval mode'),
    ).toHaveProperty('disabled', true);
    expect(fixture.patch).not.toHaveBeenCalled();
    fixture.get.mockResolvedValueOnce({
      schemaVersion: 1,
      values: {
        theme: 'dark',
        interactiveApprovalModes: { codex: 'auto' },
      },
    });
    fireEvent.click(
      screen.getByRole('button', { name: 'Retry loading preferences' }),
    );
    await waitFor(() =>
      expect(
        screen.getByLabelText('New Codex chats approval mode'),
      ).toHaveProperty('value', 'auto'),
    );
    expect(
      screen.getByLabelText('New Codex chats approval mode'),
    ).toHaveProperty('disabled', false);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(fixture.get).toHaveBeenCalledTimes(2);
    expect(fixture.patch).not.toHaveBeenCalled();
    expect(localStorage.getItem('station-device-settings-v1')).toBe(
      deviceRecord,
    );
  } finally {
    view.unmount();
  }
});

test('About you and the account preferences read fail on their own: two alerts, each with its own Retry', async () => {
  // Two stores: the account's preferences, and Station's own config (About
  // you, scope Station). One failing says nothing about the other, so each
  // alert names its own failure and retrying one leaves the other alone.
  fixture.get.mockRejectedValueOnce(new Error('Preferences unavailable'));
  fixture.configRead = 'refused';
  const view = render(tree(client()));
  try {
    const alerts = await screen.findAllByRole('alert');
    await waitFor(() => expect(screen.getAllByRole('alert')).toHaveLength(2));
    const account = screen
      .getAllByRole('alert')
      .find((alert) => alert.textContent?.includes('account preferences'));
    const aboutYou = screen
      .getAllByRole('alert')
      .find((alert) => alert.textContent?.includes('your answers'));
    expect(alerts.length).toBeGreaterThan(0);
    expect(account).toBeTruthy();
    expect(aboutYou).toBeTruthy();
    expect(account).not.toBe(aboutYou);

    // Retrying About you reads Station's config again and leaves the account
    // preferences failure where it was.
    fixture.configRead = 'ok';
    fireEvent.click(
      within(aboutYou as HTMLElement).getByRole('button', { name: 'Retry' }),
    );
    await waitFor(() => expect(screen.getAllByRole('alert')).toHaveLength(1));
    expect(screen.getByRole('alert').textContent).toContain(
      'account preferences',
    );
    expect(fixture.get).toHaveBeenCalledTimes(1);
  } finally {
    view.unmount();
  }
});

test.each(['local recovery', 'another control'] as const)(
  'cold-connect recovery preserves context and respects %s focus after user Retry',
  async (focusOwner) => {
    const recovered: AccountPreferencesView = {
      schemaVersion: 1,
      values: { interactiveApprovalModes: { codex: 'auto' } },
    };
    let finishReconnect!: (value: AccountPreferencesView) => void;
    let failReconnect!: (error: Error) => void;
    const reconnectRead = new Promise<AccountPreferencesView>(
      (resolve, reject) => {
        finishReconnect = resolve;
        failReconnect = reject;
      },
    );
    let finishRetry!: (value: AccountPreferencesView) => void;
    const retryRead = new Promise<AccountPreferencesView>((resolve) => {
      finishRetry = resolve;
    });
    fixture.get
      .mockRejectedValueOnce(new Error('Preferences unavailable'))
      .mockImplementationOnce(() => reconnectRead)
      .mockImplementationOnce(() => retryRead);
    const deviceRecord = localStorage.getItem('station-device-settings-v1');
    const view = render(
      <QueryClientProvider client={client()}>
        <button type="button">Outside account preferences</button>
        <AccountPreferencesProvider>
          <ReconnectingSection />
        </AccountPreferencesProvider>
      </QueryClientProvider>,
    );
    const outside = screen.getByRole('button', {
      name: 'Outside account preferences',
    });
    const scrollDescriptor = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      'scrollIntoView',
    );
    const scrollIntoView = vi.fn();
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      configurable: true,
      value: scrollIntoView,
    });
    outside.focus();
    try {
      await waitFor(() => expect(fixture.get).toHaveBeenCalledTimes(2));
      await act(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => resolve()),
          ),
      );
      expect(screen.getByRole('alert').textContent).toContain(
        'Couldn’t load your account preferences.',
      );
      const pending = screen.getByRole('button', {
        name: 'Loading preferences…',
      });
      expect(pending.getAttribute('aria-busy')).toBe('true');
      expect(pending).toHaveProperty('disabled', true);
      fireEvent.click(pending);
      expect(
        screen.getByLabelText('New Codex chats approval mode'),
      ).toHaveProperty('disabled', true);
      expect(fixture.get).toHaveBeenCalledTimes(2);
      expect(fixture.patch).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(outside);
      expect(scrollIntoView).not.toHaveBeenCalled();

      await act(async () => failReconnect(new Error('Still unavailable')));
      const retry = await screen.findByRole('button', {
        name: 'Retry loading preferences',
      });
      fireEvent.click(screen.getByText('About these preferences'));
      const disclosure = screen
        .getByText('About these preferences')
        .closest('details');
      expect(disclosure).toHaveProperty('open', true);
      retry.focus();
      expect(document.activeElement).toBe(retry);
      fireEvent.click(retry);
      if (focusOwner === 'another control') outside.focus();
      await waitFor(() => expect(fixture.get).toHaveBeenCalledTimes(3));
      await act(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => resolve()),
          ),
      );
      const recovery =
        focusOwner === 'local recovery'
          ? screen.getByRole('region', { name: 'Account preference recovery' })
          : null;
      const expectedFocus = recovery ?? outside;
      expect(document.activeElement).toBe(expectedFocus);
      if (recovery) {
        expect(scrollIntoView).toHaveBeenCalledExactlyOnceWith({
          block: 'nearest',
          inline: 'nearest',
          behavior: 'instant',
        });
      } else {
        expect(scrollIntoView).not.toHaveBeenCalled();
      }
      expect(disclosure).toHaveProperty('open', true);
      const loading = screen.getByRole('button', {
        name: 'Loading preferences…',
      });
      expect(loading.getAttribute('aria-busy')).toBe('true');
      expect(loading).toHaveProperty('disabled', true);
      if (recovery) {
        expect(within(recovery).getByRole('alert')).toBeTruthy();
        expect(
          within(recovery).getByRole('button', {
            name: 'Loading preferences…',
          }),
        ).toBe(loading);
      }
      fireEvent.click(loading);
      expect(fixture.get).toHaveBeenCalledTimes(3);
      expect(fixture.patch).not.toHaveBeenCalled();

      await act(async () => finishRetry(recovered));
      await waitFor(() =>
        expect(
          screen.getByLabelText('New Codex chats approval mode'),
        ).toHaveProperty('value', 'auto'),
      );
      expect(
        screen.getByLabelText('New Codex chats approval mode'),
      ).toHaveProperty('disabled', false);
      expect(screen.queryByRole('alert')).toBeNull();
      if (recovery) {
        expect(
          screen.getByRole('region', { name: 'Account preference recovery' }),
        ).toBe(recovery);
        expect(recovery.textContent).toBe(
          'Your devices share these preferences on this Station.',
        );
      }
      expect(
        screen.getAllByText(
          'Your devices share these preferences on this Station.',
        ),
      ).toHaveLength(1);
      expect(document.activeElement).toBe(expectedFocus);
      expect(disclosure).toHaveProperty('open', true);
      expect(fixture.get).toHaveBeenCalledTimes(3);
      expect(fixture.patch).not.toHaveBeenCalled();
      expect(localStorage.getItem('station-device-settings-v1')).toBe(
        deviceRecord,
      );
      expect(scrollIntoView).toHaveBeenCalledTimes(recovery ? 1 : 0);
    } finally {
      view.unmount();
      finishReconnect(recovered);
      finishRetry(recovered);
      if (scrollDescriptor) {
        Object.defineProperty(
          HTMLElement.prototype,
          'scrollIntoView',
          scrollDescriptor,
        );
      } else {
        Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
      }
    }
  },
);
test('switching accounts quarantines a late read and cannot import the previous account into the next', async () => {
  let finishA!: (value: AccountPreferencesView) => void;
  fixture.get.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finishA = resolve;
      }),
  );
  const qc = client();
  const view = render(tree(qc));
  await waitFor(() => expect(fixture.get).toHaveBeenCalledTimes(1));
  fixture.namespace = 'person-b';
  fixture.get.mockResolvedValueOnce({
    schemaVersion: 1,
    values: { theme: 'dark' },
  });
  view.rerender(tree(qc));
  await screen.findByRole('button', { name: 'Choose light' });
  await act(async () =>
    finishA({ schemaVersion: 1, values: { theme: 'light' } }),
  );
  expect(screen.getByLabelText('Current theme').textContent).toBe('dark');
  expect(fixture.patch).not.toHaveBeenCalled();
  view.unmount();
});

test('previous preferences import is explicit and cannot overwrite a saved account choice or copy hardware state', async () => {
  deviceSettingsStore.merge({
    theme: 'light',
    diffWrap: true,
    chatDockWidth: 600,
    ttsProvider: 'device-voice',
  });
  fixture.patch.mockImplementation(
    async (_base, input) =>
      ({
        schemaVersion: 1,
        values: { theme: 'dark', ...(input as AccountPreferencesPatch) },
      }) as AccountPreferencesView,
  );
  const view = render(tree(client()));
  await screen.findByRole('button', { name: 'Import previous preferences' });
  expect(fixture.patch).not.toHaveBeenCalled();
  fireEvent.click(
    screen.getByRole('button', { name: 'Import previous preferences' }),
  );
  await waitFor(() => expect(fixture.patch).toHaveBeenCalledTimes(1));
  expect(fixture.patch.mock.calls[0]?.[1]).toEqual({ diffWrap: true });
  view.unmount();
  expect(deviceSettingsStore.get('chatDockWidth')).toBe(600);
  expect(deviceSettingsStore.get('ttsProvider')).toBe('device-voice');
});

test('the import is offered only while this device holds a choice the account lacks', async () => {
  // The account has its own theme, so this device has nothing to add.
  deviceSettingsStore.merge({ theme: 'light', chatDockWidth: 600 });
  const view = render(tree(client()));
  await screen.findByText(
    'Your devices share these preferences on this Station.',
  );
  expect(
    screen.queryByRole('button', { name: 'Import previous preferences' }),
  ).toBeNull();
  view.unmount();
});

test('an import stays on screen until it is known how it ended', async () => {
  deviceSettingsStore.merge({ diffWrap: true });
  const name = { name: 'Import previous preferences' };
  let answer: { refuse: (error: Error) => void } | undefined;
  fixture.patch.mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        answer = { refuse: reject };
      }),
  );
  const view = render(tree(client()));
  fireEvent.click(await screen.findByRole('button', name));
  await waitFor(() => expect(answer).toBeDefined());
  // The choices count as the account's while they are on their way.
  expect(screen.getByRole('button', name)).toHaveProperty('disabled', true);

  answer?.refuse(new StationHttpError(422));
  await screen.findByText('This choice isn’t saved.');
  fixture.patch.mockResolvedValueOnce({
    schemaVersion: 1,
    values: { theme: 'dark', diffWrap: true },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await waitFor(() => expect(screen.queryByRole('button', name)).toBeNull());
  expect(fixture.patch).toHaveBeenCalledTimes(2);
  expect(fixture.patch.mock.calls[1]?.[3]).toBe(true);
  view.unmount();
});

test('rapid favorite actions compose while the first save is pending', async () => {
  const empty = { favorites: [], recents: [], hidden: [], order: [] };
  fixture.get.mockResolvedValueOnce({
    schemaVersion: 1,
    values: { modelPickerPreferences: empty },
    revision: 'initial',
  });
  let finishFirst!: (value: AccountPreferencesView) => void;
  fixture.patch.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finishFirst = resolve;
      }),
  );
  fixture.patch.mockImplementationOnce(async (_base, patch) => ({
    schemaVersion: 1,
    values: patch as AccountPreferencesView['values'],
    revision: 'second',
  }));
  const view = render(tree(client()));
  await screen.findByRole('button', { name: 'Choose light' });
  act(() => {
    updateModelPickerPreferences((value) => ({
      ...value,
      favorites: [...value.favorites, 'a'],
    }));
    updateModelPickerPreferences((value) => ({
      ...value,
      favorites: [...value.favorites, 'b'],
    }));
  });
  await waitFor(() => expect(fixture.patch).toHaveBeenCalledTimes(1));
  expect(readModelPickerPreferences().favorites).toEqual(['a', 'b']);
  await act(async () =>
    finishFirst({
      schemaVersion: 1,
      values: { modelPickerPreferences: { ...empty, favorites: ['a'] } },
      revision: 'first',
    }),
  );
  await waitFor(() => expect(fixture.patch).toHaveBeenCalledTimes(2));
  expect(fixture.patch.mock.calls[1]?.[1]).toMatchObject({
    modelPickerPreferences: { favorites: ['a', 'b'] },
  });
  expect(fixture.patch.mock.calls[1]?.[2]).toMatchObject({
    headers: { 'If-Match': 'first' },
  });
  await waitFor(() =>
    expect(readModelPickerPreferences().favorites).toEqual(['a', 'b']),
  );
  view.unmount();
});

test('show all after a hide acknowledgement saves before the view receives the new revision', async () => {
  const empty = { favorites: [], recents: [], hidden: [], order: [] };
  fixture.get.mockResolvedValueOnce({
    schemaVersion: 1,
    values: { modelPickerPreferences: empty },
    revision: 'initial',
  });
  const qc = client();
  let revision = 'initial';
  fixture.patch.mockImplementation(async (_base, patch, options) => {
    const sent = (options as { headers?: Record<string, string> }).headers;
    if (sent?.['If-Match'] !== revision) throw new StationHttpError(409);
    const values = patch as AccountPreferencesView['values'];
    revision = values.modelPickerPreferences?.hidden.length
      ? 'hidden'
      : 'shown';
    return { schemaVersion: 1, values, revision };
  });
  const view = render(tree(qc));
  await screen.findByRole('button', { name: 'Choose light' });

  // The query cache hears the acknowledgement before React binds it to the
  // picker. An action in that gap still uses the visible optimistic state.
  const unsubscribe = qc.getQueryCache().subscribe((event) => {
    if (
      event.type !== 'updated' ||
      event.action.type !== 'success' ||
      (event.query.state.data as AccountPreferencesView | undefined)
        ?.revision !== 'hidden'
    )
      return;
    unsubscribe();
    updateModelPickerPreferences((value) => ({ ...value, hidden: [] }));
  });
  act(() => {
    updateModelPickerPreferences((value) => ({ ...value, hidden: ['model'] }));
  });
  try {
    await waitFor(() => expect(revision).toBe('shown'));
    expect(readModelPickerPreferences().hidden).toEqual([]);
    expect(fixture.patch).toHaveBeenCalledTimes(2);
  } finally {
    unsubscribe();
    view.unmount();
  }
});

test('a cached mount re-reads saved preferences even when the app default disables refetchOnMount', async () => {
  const qc = client();
  qc.setDefaultOptions({ queries: { retry: false, refetchOnMount: false } });
  qc.setQueryData(['account-preferences', 'person-a', undefined], {
    schemaVersion: 1,
    values: { theme: 'light' },
  });
  fixture.get.mockResolvedValueOnce({
    schemaVersion: 1,
    values: { theme: 'dark' },
  });
  const view = render(tree(qc));
  await waitFor(() => expect(fixture.get).toHaveBeenCalledTimes(1));
  await waitFor(() =>
    expect(screen.getByLabelText('Current theme').textContent).toBe('dark'),
  );
  view.unmount();
});

test('unknown authority holds an inherited choice; a different verified account retires it', async () => {
  activeChatsStore.initChat('inherited-default');
  activeChatsStore.updateChat('inherited-default', {
    queuedApprovalMode: 'never',
    queuedApprovalDefaultNamespace: 'person-a',
  });
  fixture.namespace = null;
  const qc = client();
  const view = render(tree(qc));
  expect(
    activeChatsStore.getSnapshot()['inherited-default']?.queuedApprovalMode,
  ).toBe('never');
  fixture.namespace = 'person-b';
  view.rerender(tree(qc));
  await screen.findByRole('button', { name: 'Choose light' });
  expect(
    activeChatsStore.getSnapshot()['inherited-default']?.queuedApprovalMode,
  ).toBeUndefined();
  view.unmount();
});

test('value controls can reset while boolean preferences use their toggle without changing the device record', async () => {
  deviceSettingsStore.merge({ theme: 'light' });
  fixture.get.mockResolvedValueOnce({
    schemaVersion: 1,
    values: {
      theme: 'light',
      smoothReveal: true,
      bufferedDelivery: true,
      chatDockAutoHide: true,
    },
  });
  fixture.patch
    .mockResolvedValueOnce({
      schemaVersion: 1,
      values: {
        smoothReveal: true,
        bufferedDelivery: true,
        chatDockAutoHide: true,
      },
    })
    .mockResolvedValueOnce({
      schemaVersion: 1,
      values: { chatDockAutoHide: true },
    })
    .mockResolvedValueOnce({
      schemaVersion: 1,
      values: { chatDockAutoHide: false },
    });
  const view = render(tree(client()));
  fireEvent.click(
    await screen.findByRole('button', { name: 'Reset Theme to default' }),
  );
  // #4407: with nothing saved, the default mode is System.
  await waitFor(() =>
    expect(screen.getByLabelText('Current theme').textContent).toBe('system'),
  );
  expect(
    screen.queryByRole('button', {
      name: 'Reset Auto-hide chat dock to default',
    }),
  ).toBeNull();
  expect(fixture.patch.mock.calls[0]?.[1]).toEqual({ theme: null });
  fireEvent.click(
    screen.getByRole('button', { name: 'Reset Answer delivery to default' }),
  );
  await waitFor(() => expect(fixture.patch).toHaveBeenCalledTimes(2));
  expect(fixture.patch.mock.calls[1]?.[1]).toEqual({
    smoothReveal: null,
    bufferedDelivery: null,
  });
  await waitFor(() =>
    expect(
      screen.queryByRole('button', {
        name: 'Reset Answer delivery to default',
      }),
    ).toBeNull(),
  );
  fireEvent.click(screen.getByRole('switch', { name: 'Auto-hide chat dock' }));
  await waitFor(() =>
    expect(
      screen
        .getByRole('switch', { name: 'Auto-hide chat dock' })
        .getAttribute('aria-checked'),
    ).toBe('false'),
  );
  expect(fixture.patch.mock.calls[2]?.[1]).toEqual({ chatDockAutoHide: false });
  view.unmount();
  // The device record is untouched. (The resolved theme right after the
  // boundary unmounts is the account's, held until a definite no-person
  // answer; releasing it shows the device record again.)
  expect(deviceSettingsStore.getEnvelope().values.theme).toBe('light');
  deviceSettingsStore.releaseBootAppearance();
  expect(deviceSettingsStore.get('theme')).toBe('light');
});

test('an offline preference waits visibly and saves after reconnect', async () => {
  const view = render(tree(client()));
  await screen.findByRole('button', { name: 'Choose light' });
  onlineManager.setOnline(false);
  fireEvent.click(screen.getByRole('button', { name: 'Choose light' }));
  await screen.findByText('Waiting for connection. Changes aren’t saved yet.');
  expect(fixture.patch).not.toHaveBeenCalled();
  fixture.patch.mockResolvedValueOnce({
    schemaVersion: 1,
    values: { theme: 'light' },
  });
  act(() => onlineManager.setOnline(true));
  await waitFor(() => expect(fixture.patch).toHaveBeenCalledTimes(1));
  await waitFor(() =>
    expect(screen.queryByText('Saving account preferences…')).toBeNull(),
  );
  expect(screen.getByLabelText('Current theme').textContent).toBe('light');
  view.unmount();
});

test('a choice whose answer got lost is found out and never asked about', async () => {
  const toast = vi.spyOn(toastStore, 'show');
  const view = render(tree(client()));
  await screen.findByRole('button', { name: 'Choose light' });
  // Stored, but the answer never came back.
  fixture.patch.mockRejectedValueOnce(new TypeError('Failed to fetch'));
  fixture.get.mockResolvedValue({
    schemaVersion: 1,
    values: { theme: 'light' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Choose light' }));
  await waitFor(() =>
    expect(screen.queryByText('Saving account preferences…')).toBeNull(),
  );
  expect(screen.getByLabelText('Current theme').textContent).toBe('light');
  expect(fixture.patch).toHaveBeenCalledTimes(1);
  expect(toast).not.toHaveBeenCalled();
  toast.mockRestore();
  view.unmount();
});

test('a choice that never arrived is sent again by Station', async () => {
  const view = render(tree(client()));
  await screen.findByRole('button', { name: 'Choose light' });
  fixture.patch
    .mockRejectedValueOnce(new StationHttpError(502))
    .mockResolvedValueOnce({ schemaVersion: 1, values: { theme: 'light' } });
  fireEvent.click(screen.getByRole('button', { name: 'Choose light' }));
  await waitFor(() => expect(fixture.patch).toHaveBeenCalledTimes(2));
  expect(fixture.patch.mock.calls[1]?.[1]).toEqual({ theme: 'light' });
  await waitFor(() =>
    expect(screen.queryByText('Saving account preferences…')).toBeNull(),
  );
  expect(screen.getByLabelText('Current theme').textContent).toBe('light');
  view.unmount();
});

test('a later choice from another device stays, and the row says so', async () => {
  const view = render(tree(client()));
  const select = await screen.findByLabelText('New Codex chats approval mode');
  fixture.patch.mockRejectedValueOnce(new TypeError('Failed to fetch'));
  fixture.get.mockResolvedValue({
    schemaVersion: 1,
    values: { theme: 'dark', interactiveApprovalModes: { codex: 'ask' } },
  });
  fireEvent.change(select, { target: { value: 'auto' } });
  await screen.findByText(
    'Changed on another device, so your choice wasn’t saved.',
  );
  await waitFor(() => expect(select).toHaveProperty('value', 'ask'));
  expect(fixture.patch).toHaveBeenCalledTimes(1);
  view.unmount();
});

test('a cross-device conflict says so and shows the other choice by itself', async () => {
  fixture.patch.mockRejectedValueOnce(new StationHttpError(409));
  const view = render(tree(client()));
  await screen.findByRole('button', { name: 'Choose light' });
  fixture.get.mockResolvedValue({
    schemaVersion: 1,
    values: {
      modelPickerPreferences: {
        favorites: ['other-device'],
        hidden: [],
        order: [],
        recents: [],
      },
    },
  });
  act(() => {
    updateModelPickerPreferences((value) => ({
      ...value,
      favorites: ['stale-choice'],
    }));
  });
  await screen.findByText(
    'Changed on another device, so your last change wasn’t saved.',
  );
  await waitFor(() =>
    expect(readModelPickerPreferences().favorites).toEqual(['other-device']),
  );
  view.unmount();
});

test("only a refused credential releases the previous account's cached appearance; pending and unverified authority keep it", () => {
  const seed = () => {
    localStorage.setItem(
      'station-appearance-v1',
      JSON.stringify({
        version: 1,
        source: 'account',
        theme: 'light',
        colorTheme: 'nord',
        colorThemeFlavor: null,
        colorThemeAccent: null,
      }),
    );
    deviceSettingsStore.reloadFromStorage();
  };
  fixture.namespace = null;
  // Offline or an older server, and a native relay account not ready yet (no
  // request scope, reported 'unavailable'): possibly the same person.
  for (const status of ['unverified', 'unavailable'] as const) {
    seed();
    fixture.status = status;
    fixture.refused = false;
    const view = render(tree(client()));
    expect(deviceSettingsStore.getAppearanceSource(), status).toBe('cache');
    expect(screen.getByLabelText('Current theme').textContent).toBe('light');
    view.unmount();
  }
  // A 401: no person.
  seed();
  fixture.status = 'unavailable';
  fixture.refused = true;
  const view = render(tree(client()));
  expect(deviceSettingsStore.getAppearanceSource()).toBe('device');
  expect(screen.getByLabelText('Current theme').textContent).toBe('system');
  view.unmount();
});

test('a dropped connection that remounts the account boundary keeps the account appearance throughout', async () => {
  // AuthorityQueryProvider swaps its subtree for "Checking Station access"
  // while it re-observes after a network blip, unmounting this boundary, then
  // remounts it and the preferences refetch. Nothing in that is "no person":
  // mode and color theme stay the account's the whole way.
  fixture.get.mockResolvedValue({
    schemaVersion: 1,
    values: { theme: 'light', colorTheme: 'catppuccin' },
  });
  const seen = () => {
    const { theme, colorTheme } = deviceSettingsStore.getSnapshot();
    return { theme, colorTheme };
  };
  const qc = client();
  const view = render(tree(qc));
  await screen.findByRole('button', { name: 'Choose light' });
  await waitFor(() =>
    expect(seen()).toEqual({ theme: 'light', colorTheme: 'catppuccin' }),
  );
  expect(document.documentElement.getAttribute('data-theme')).toBe('light');
  // The blip: the boundary is gone.
  view.unmount();
  expect(seen()).toEqual({ theme: 'light', colorTheme: 'catppuccin' });
  // Back, with the preferences still loading.
  let answer: (value: AccountPreferencesView) => void = () => {};
  fixture.get.mockImplementation(
    () =>
      new Promise((resolve) => {
        answer = resolve;
      }),
  );
  const again = render(tree(client()));
  expect(seen()).toEqual({ theme: 'light', colorTheme: 'catppuccin' });
  expect(document.documentElement.getAttribute('data-theme')).toBe('light');
  await act(async () =>
    answer({
      schemaVersion: 1,
      values: { theme: 'light', colorTheme: 'catppuccin' },
    }),
  );
  await screen.findByRole('button', { name: 'Choose light' });
  expect(seen()).toEqual({ theme: 'light', colorTheme: 'catppuccin' });
  again.unmount();
  deviceSettingsStore.releaseBootAppearance();
});

test('a held appearance belongs to its account: switching person drops it', async () => {
  fixture.get.mockResolvedValue({
    schemaVersion: 1,
    values: { theme: 'light', colorTheme: 'catppuccin' },
  });
  const seen = () => {
    const { theme, colorTheme } = deviceSettingsStore.getSnapshot();
    return { theme, colorTheme };
  };
  const view = render(tree(client()));
  await waitFor(() =>
    expect(seen()).toEqual({ theme: 'light', colorTheme: 'catppuccin' }),
  );
  view.unmount();
  // Person B's preferences never arrive.
  fixture.namespace = 'person-b';
  fixture.get.mockRejectedValue(new Error('preferences unavailable'));
  const other = render(tree(client()));
  // B never sees A's appearance; B has the device's own until B's arrive.
  expect(seen()).toEqual({ theme: 'system', colorTheme: 'station' });
  await waitFor(() => expect(fixture.get).toHaveBeenCalled());
  expect(seen()).toEqual({ theme: 'system', colorTheme: 'station' });
  expect(deviceSettingsStore.getAppearanceSource()).not.toBe('cache');
  other.unmount();
});

function PinsProbe() {
  const account = useAccountPreferences();
  const [outcome, setOutcome] = useState('none');
  return (
    <>
      <output aria-label="Outcome">{outcome}</output>
      <button
        type="button"
        onClick={() =>
          account.save(
            { customizePinOp: { op: 'pin', id: 'tools' } },
            false,
            (saved) => setOutcome(String(saved)),
          )
        }
      >
        Pin Tools and report
      </button>
      <output aria-label="Refused">{String(account.pinsRefused)}</output>
      <output aria-label="Pins">
        {(account.data?.values.customizePins ?? []).join(',')}
      </output>
      <button
        type="button"
        onClick={() =>
          account.save({ customizePinOp: { op: 'pin', id: 'tools' } })
        }
      >
        Pin Tools
      </button>
    </>
  );
}

function pinsTree(qc: QueryClient) {
  return (
    <QueryClientProvider client={qc}>
      <AccountPreferencesProvider>
        <PinsProbe />
      </AccountPreferencesProvider>
    </QueryClientProvider>
  );
}

test('a pin is saved as one operation, shown at once, and settles on the list the Station answers with', async () => {
  fixture.get.mockResolvedValue({
    schemaVersion: 1,
    values: { customizePins: ['agents'] },
  });
  // Another device pinned Engines since this one read; the answer has it.
  fixture.patch.mockResolvedValueOnce({
    schemaVersion: 1,
    values: { customizePins: ['agents', 'engines', 'tools'] },
  });
  const view = render(pinsTree(client()));
  await waitFor(() =>
    expect(screen.getByLabelText('Pins').textContent).toBe('agents'),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Pin Tools' }));
  expect(screen.getByLabelText('Pins').textContent).toBe('agents,tools');
  await waitFor(() =>
    expect(screen.getByLabelText('Pins').textContent).toBe(
      'agents,engines,tools',
    ),
  );
  expect(fixture.patch.mock.calls[0]?.[1]).toEqual({
    customizePinOp: { op: 'pin', id: 'tools' },
  });
  view.unmount();
});

test('a refused pin drops the guess and reads what the Station holds now', async () => {
  fixture.get
    .mockReset()
    .mockResolvedValueOnce({
      schemaVersion: 1,
      values: { customizePins: ['agents'] },
    })
    .mockResolvedValue({
      schemaVersion: 1,
      values: { customizePins: ['agents', 'engines'] },
    });
  fixture.patch.mockRejectedValueOnce(new StationHttpError(422));
  const view = render(pinsTree(client()));
  await waitFor(() =>
    expect(screen.getByLabelText('Pins').textContent).toBe('agents'),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Pin Tools' }));
  await waitFor(() =>
    expect(screen.getByLabelText('Pins').textContent).toBe('agents,engines'),
  );
  expect(fixture.get.mock.calls.length).toBeGreaterThanOrEqual(2);
  view.unmount();
});

test('a 400 that is not a schema refusal of the pin leaves pins available, and says so with a toast', async () => {
  const toast = vi.spyOn(toastStore, 'show');
  fixture.get.mockReset().mockResolvedValue({
    schemaVersion: 1,
    values: { customizePins: [] },
  });
  fixture.patch.mockRejectedValueOnce(
    new StationHttpError(400, 'bad', { code: 'something_else' }),
  );
  const view = render(pinsTree(client()));
  await waitFor(() =>
    expect(screen.getByLabelText('Refused').textContent).toBe('false'),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Pin Tools' }));
  await waitFor(() => expect(toast).toHaveBeenCalled());
  expect(screen.getByLabelText('Refused').textContent).toBe('false');
  toast.mockRestore();
  view.unmount();
});

test('a schema refusal of a pin operation marks this Station as unable to save pins, for the session, with no toast', async () => {
  const toast = vi.spyOn(toastStore, 'show');
  fixture.get.mockReset().mockResolvedValue({
    schemaVersion: 1,
    values: { customizePins: [] },
  });
  fixture.patch.mockRejectedValueOnce(
    new StationHttpError(400, 'refused', {
      code: 'invalid_account_preferences',
    }),
  );
  const view = render(pinsTree(client()));
  await waitFor(() =>
    expect(screen.getByLabelText('Refused').textContent).toBe('false'),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Pin Tools' }));
  await waitFor(() =>
    expect(screen.getByLabelText('Refused').textContent).toBe('true'),
  );
  expect(toast).not.toHaveBeenCalled();
  // Remembered for the session: a remount of the provider still knows.
  view.unmount();
  const again = render(pinsTree(client()));
  await waitFor(() =>
    expect(screen.getByLabelText('Refused').textContent).toBe('true'),
  );
  toast.mockRestore();
  again.unmount();
});

test('a pin write reports once whether the Station confirmed it: true when it did', async () => {
  fixture.get.mockReset().mockResolvedValue({
    schemaVersion: 1,
    values: { customizePins: [] },
  });
  fixture.patch.mockResolvedValueOnce({
    schemaVersion: 1,
    values: { customizePins: ['tools'] },
  });
  const view = render(pinsTree(client()));
  await waitFor(() =>
    expect(screen.getByLabelText('Pins').textContent).toBe(''),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Pin Tools and report' }));
  expect(screen.getByLabelText('Outcome').textContent).toBe('none');
  await waitFor(() =>
    expect(screen.getByLabelText('Outcome').textContent).toBe('true'),
  );
  view.unmount();
});

test('a pin write that fails reports false, and never true', async () => {
  fixture.get.mockReset().mockResolvedValue({
    schemaVersion: 1,
    values: { customizePins: [] },
  });
  fixture.patch.mockRejectedValueOnce(new StationHttpError(422));
  const view = render(pinsTree(client()));
  await waitFor(() =>
    expect(screen.getByLabelText('Pins').textContent).toBe(''),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Pin Tools and report' }));
  await waitFor(() =>
    expect(screen.getByLabelText('Outcome').textContent).toBe('false'),
  );
  view.unmount();
});

function WaitProbe({ waitMs }: { waitMs?: number }) {
  const account = useAccountPreferences();
  const [answer, setAnswer] = useState('none');
  return (
    <>
      <button
        type="button"
        onClick={() =>
          account.save({ customizePinOp: { op: 'pin', id: 'tools' } })
        }
      >
        Save a pin
      </button>
      <button
        type="button"
        onClick={() =>
          void account
            .whenSaved?.(waitMs)
            .then((settled) => setAnswer(String(settled)))
        }
      >
        Wait for saves
      </button>
      <output aria-label="Waited">{answer}</output>
      <output aria-label="Saving">{String(account.saving)}</output>
    </>
  );
}

function waitTree(qc: QueryClient, waitMs?: number) {
  return (
    <QueryClientProvider client={qc}>
      <AccountPreferencesProvider>
        <WaitProbe waitMs={waitMs} />
      </AccountPreferencesProvider>
    </QueryClientProvider>
  );
}

test('whenSaved resolves at once when no preference write is in flight', async () => {
  fixture.get.mockReset().mockResolvedValue({
    schemaVersion: 1,
    values: { customizePins: [] },
  });
  const view = render(waitTree(client()));
  await waitFor(() => expect(screen.getByLabelText('Saving')).toBeTruthy());
  fireEvent.click(screen.getByRole('button', { name: 'Wait for saves' }));
  await waitFor(() =>
    expect(screen.getByLabelText('Waited').textContent).toBe('true'),
  );
  view.unmount();
});

test('whenSaved holds a caller until the write in flight settles, saved or refused', async () => {
  fixture.get.mockReset().mockResolvedValue({
    schemaVersion: 1,
    values: { customizePins: [] },
  });
  let finish!: (value: AccountPreferencesView) => void;
  fixture.patch.mockReset().mockImplementationOnce(
    () =>
      new Promise<AccountPreferencesView>((resolve) => {
        finish = resolve;
      }),
  );
  const view = render(waitTree(client()));
  await waitFor(() => expect(screen.getByLabelText('Saving')).toBeTruthy());
  fireEvent.click(screen.getByRole('button', { name: 'Save a pin' }));
  await waitFor(() =>
    expect(screen.getByLabelText('Saving').textContent).toBe('true'),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Wait for saves' }));
  // Still held while the write is in flight.
  await new Promise((resolve) => setTimeout(resolve, 60));
  expect(screen.getByLabelText('Waited').textContent).toBe('none');
  await act(async () => {
    finish({ schemaVersion: 1, values: { customizePins: ['tools'] } });
  });
  await waitFor(() =>
    expect(screen.getByLabelText('Waited').textContent).toBe('true'),
  );
  view.unmount();
});

test('whenSaved gives up, saying so, when the write does not settle in time', async () => {
  fixture.get.mockReset().mockResolvedValue({
    schemaVersion: 1,
    values: { customizePins: [] },
  });
  fixture.patch.mockReset().mockImplementationOnce(() => new Promise(() => {}));
  const view = render(waitTree(client(), 80));
  await waitFor(() => expect(screen.getByLabelText('Saving')).toBeTruthy());
  fireEvent.click(screen.getByRole('button', { name: 'Save a pin' }));
  await waitFor(() =>
    expect(screen.getByLabelText('Saving').textContent).toBe('true'),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Wait for saves' }));
  await waitFor(() =>
    expect(screen.getByLabelText('Waited').textContent).toBe('false'),
  );
  view.unmount();
});
