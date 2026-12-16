/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import PluginUpdates from '../PluginUpdates';

const fetch = vi.hoisted(() => vi.fn());
vi.mock('@kontourai/station-sdk/client', async (actual) => ({
  ...(await actual<typeof import('@kontourai/station-sdk/client')>()),
  authenticatedFetch: fetch,
}));
vi.mock('../../../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => ({
    apiBase: 'https://station.test',
    authorityKey: 'owner',
  }),
}));
vi.mock('../../../hooks/useUnsavedGuard', () => ({
  useUnsavedGuard: () => ({ DiscardModal: () => null }),
}));
afterEach(() => {
  cleanup();
  fetch.mockReset();
});
function mount() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  render(
    <QueryClientProvider client={client}>
      <PluginUpdates name="drops" onManaged={vi.fn()} />
    </QueryClientProvider>,
  );
}
const click = async (name: string) =>
  fireEvent.click(await screen.findByRole('button', { name }));
const choose = (name: string, value: string) =>
  fireEvent.change(screen.getByRole('combobox', { name }), {
    target: { value },
  });
const initial = { revision: 'a', version: '0.3.0', defaultMode: 'notify' };
const reply = (data: object) =>
  fetch.mockResolvedValueOnce(Response.json({ success: true, data }));
const policy = {
  source: '/drops',
  publicKey: 'key',
  mode: 'automatic',
  channel: 'stable',
  protect: true,
  rehearse: true,
  window: 'overnight',
};
const last = () => JSON.parse(fetch.mock.calls.at(-1)![1].body);
test('settings, confirmations, check, apply, restore and removal use the displayed revision and scoped host', async () => {
  reply(initial);
  mount();
  fireEvent.click(
    await screen.findByText('Set up updates or pin this version'),
  );
  choose('Station default', 'automatic');
  choose('This app', 'automatic');
  choose('When to install', 'overnight');
  fireEvent.change(screen.getByLabelText(/Original installation source/), {
    target: { value: '/drops' },
  });
  fireEvent.change(screen.getByLabelText(/Publisher public key/), {
    target: { value: 'key' },
  });
  fireEvent.click(screen.getByRole('switch', { name: /offline rehearsal/ }));
  await click('Save settings');
  await click('Cancel');
  expect(fetch).toHaveBeenCalledTimes(1);
  const saved = { ...initial, defaultMode: 'automatic', revision: 'b', policy };
  reply(saved);
  await click('Save settings');
  await click('Confirm save');
  await screen.findByText('Change update settings');
  expect(last()).toEqual({
    action: 'save',
    revision: 'a',
    defaultMode: 'automatic',
    policy,
  });
  expect(fetch).toHaveBeenLastCalledWith(
    'https://station.test/api/plugins/drops/releases',
    expect.objectContaining({
      requestScope: expect.objectContaining({ authorityKey: 'owner' }),
    }),
  );
  const available = {
    ...saved,
    revision: 'c',
    candidate: {
      version: '0.3.1',
      digest: 'sha256:abc',
      notes: 'New reminder',
    },
  };
  reply(available);
  await click('Check now');
  await screen.findByText('New reminder');
  expect(last()).toEqual({ action: 'check', revision: 'b' });
  reply({ ...available, revision: 'rechecked' });
  await click('More update options');
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Check again' }));
  await waitFor(() =>
    expect(last()).toEqual({ action: 'check', revision: 'c' }),
  );
  await click('Install 0.3.1');
  await click('Cancel');
  expect(last().action).toBe('check');
  reply({ ...saved, revision: 'd', previous: '0.3.0', version: '0.3.1' });
  await click('Install 0.3.1');
  await click('Confirm apply');
  await screen.findByRole('button', { name: 'Restore 0.3.0' });
  expect(last()).toEqual({
    action: 'apply',
    revision: 'rechecked',
    digest: 'sha256:abc',
  });
  reply({ ...saved, revision: 'e', policy: { ...policy, mode: 'pinned' } });
  await click('Restore 0.3.0');
  await click('Confirm rollback');
  await screen.findByText(/Installed 0.3.0 · Pinned/);
  expect(last()).toEqual({ action: 'rollback', revision: 'd' });
  expect(screen.queryByRole('button', { name: 'Check now' })).toBeNull();
  fireEvent.click(screen.getByText('Change update settings'));
  reply(initial);
  await click('Remove policy');
  await click('Confirm removal');
  await screen.findByText('Set up updates or pin this version');
  expect(last()).toEqual({ action: 'forget', revision: 'e' });
});
test('unsupported hosts offer retry, development disallows automatic installs and drafts can be discarded', async () => {
  fetch.mockResolvedValueOnce(new Response(null, { status: 404 }));
  mount();
  await screen.findByText("Couldn't load updates");
  reply(initial);
  await click('Retry');
  fireEvent.click(
    await screen.findByText('Set up updates or pin this version'),
  );
  choose('Release channel', 'development');
  expect(
    screen.queryByRole('option', {
      name: 'Update automatically',
      selected: true,
    }),
  ).toBeNull();
  expect(
    (screen.getByRole('combobox', { name: 'This app' }) as HTMLSelectElement)
      .value,
  ).toBe('notify');
  expect(screen.queryByLabelText(/Publisher public key/)).toBeNull();
  await click('Discard changes');
  await waitFor(() =>
    expect(
      (screen.getByLabelText('Release channel') as HTMLSelectElement).value,
    ).toBe('stable'),
  );
  expect(fetch).toHaveBeenCalledTimes(2);
});
