/**
 * @vitest-environment jsdom
 *
 * About you at the fetch boundary: the real config context and SDK mutation
 * talk to a fake `/config/app` that sanitizes and persists through the real
 * config loader, with each PUT held or refused on demand. What these prove is
 * what is on disk, not what the radios show.
 */
import { sanitizeAppConfigUpdate } from '@kontourai/station-contracts/settings-registry';
import { _setApiBase } from '@kontourai/station-sdk';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

// Server owners compile in their own lane; load the real fixtures without
// adding the server-only dependency graph to the browser typecheck.
const serverModule = (path: string) => `../../../../../src-server/${path}`;
const { trackTempDirs } = await import(
  serverModule('__test-utils__/temp-dirs.js')
);
const { ConfigLoader } = await import(serverModule('domain/config-loader.js'));

import { AboutYouSettings } from '../AboutYouSettings';
import { resetAboutYouWritesForTests } from '../about-you-writes';

vi.mock('../../../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: 'http://station.test' }),
}));

const makeTempDir = trackTempDirs();

type Held = {
  body: Record<string, unknown>;
  release: () => void;
  fail: () => void;
};

let loader: InstanceType<typeof ConfigLoader>;
let puts: Held[];
let hold: boolean;
let refuse: boolean;
let finished: Array<Record<string, unknown>>;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

async function persisted() {
  return (await loader.loadAppConfig()).userProfile;
}

beforeEach(async () => {
  loader = new ConfigLoader({
    projectHomeDir: makeTempDir('station-about-you-'),
    watchFiles: false,
  });
  await loader.loadAppConfig();
  resetAboutYouWritesForTests();
  _setApiBase('http://station.test');
  puts = [];
  hold = false;
  refuse = false;
  finished = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (!String(input).includes('/config/app')) return json({}, 404);
      if (init?.method !== 'PUT')
        return json({ success: true, data: await loader.loadAppConfig() });
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      let failed = refuse;
      if (hold) {
        await new Promise<void>((resolve) => {
          puts.push({
            body,
            release: resolve,
            fail: () => {
              failed = true;
              resolve();
            },
          });
        });
      }
      if (failed) return json({ success: false, error: 'unavailable' }, 503);
      const { accepted } = sanitizeAppConfigUpdate(body);
      const data = await loader.updateAppConfig(accepted);
      finished.push(body);
      return json({ success: true, data });
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function mount() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const tree = (
    <QueryClientProvider client={client}>
      <AboutYouSettings />
    </QueryClientProvider>
  );
  let view = render(tree);
  return {
    client,
    // Leaving Settings and coming back: the same QueryClient, a new mount.
    leave: () => view.unmount(),
    back: () => {
      view = render(tree);
    },
  };
}
const radio = (name: string) =>
  screen.getByRole('radio', { name }) as HTMLInputElement;
const pick = (name: string) => fireEvent.click(radio(name));

describe('About you › what stays on disk', () => {
  test('the last choice wins when the first write is still outstanding', async () => {
    await loader.updateAppConfig({
      userProfile: { role: 'manager', comfort: 'comfortable' },
    });
    mount();
    await waitFor(() => expect(radio('Manager or lead').checked).toBe(true));
    hold = true;
    pick('Researcher');
    await waitFor(() => expect(puts).toHaveLength(1));
    pick('I build them');
    // The second answer is not sent past the first: nothing races it to disk.
    expect(puts).toHaveLength(1);
    expect(screen.queryByText('Saved')).toBeNull();

    puts[0].release();
    await waitFor(() => expect(puts).toHaveLength(2));
    puts[1].release();
    expect(await screen.findByText('Saved')).toBeTruthy();

    expect(await persisted()).toEqual({
      role: 'researcher',
      comfort: 'expert',
    });
    expect(radio('Researcher').checked).toBe(true);
    expect(radio('I build them').checked).toBe(true);
  });

  test('"Saved" does not appear while a newer choice is not yet durable', async () => {
    mount();
    await waitFor(() =>
      expect(radio('Researcher').matches(':disabled')).toBe(false),
    );
    hold = true;
    pick('Researcher');
    await waitFor(() => expect(puts).toHaveLength(1));
    pick('Manager or lead');
    puts[0].release();
    await waitFor(() => expect(puts).toHaveLength(2));
    expect(screen.queryByText('Saved')).toBeNull();
    expect(screen.getByText('Saving…')).toBeTruthy();
    puts[1].release();
    expect(await screen.findByText('Saved')).toBeTruthy();
    expect(await persisted()).toEqual({ role: 'manager' });
  });

  test('choices made while one write is out collapse into the last one', async () => {
    mount();
    await waitFor(() =>
      expect(radio('Researcher').matches(':disabled')).toBe(false),
    );
    hold = true;
    pick('Researcher');
    await waitFor(() => expect(puts).toHaveLength(1));
    pick('Engineer');
    pick('Manager or lead');
    puts[0].release();
    await waitFor(() => expect(puts).toHaveLength(2));
    expect(puts[1].body).toEqual({ userProfile: { role: 'manager' } });
    puts[1].release();
    expect(await screen.findByText('Saved')).toBeTruthy();
    expect(puts).toHaveLength(2);
    expect(await persisted()).toEqual({ role: 'manager' });
  });

  test('a refused Clear keeps showing the saved answers and says so on the row', async () => {
    await loader.updateAppConfig({
      userProfile: { role: 'manager', comfort: 'comfortable' },
    });
    mount();
    await waitFor(() => expect(radio('Manager or lead').checked).toBe(true));
    refuse = true;
    fireEvent.click(screen.getByRole('button', { name: 'Clear answers' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Your saved answers are unchanged.');
    expect(screen.queryByText('Saved')).toBeNull();
    expect(radio('Manager or lead').checked).toBe(true);
    expect(screen.getByRole('button', { name: 'Clear answers' })).toBeTruthy();
    expect(await persisted()).toEqual({
      role: 'manager',
      comfort: 'comfortable',
    });
  });

  test('a refused choice goes back to what is saved', async () => {
    await loader.updateAppConfig({ userProfile: { role: 'manager' } });
    mount();
    await waitFor(() => expect(radio('Manager or lead').checked).toBe(true));
    refuse = true;
    pick('Engineer');
    expect((await screen.findByRole('alert')).textContent).toContain(
      'Your saved answers are unchanged.',
    );
    expect(radio('Manager or lead').checked).toBe(true);
    expect(radio('Engineer').checked).toBe(false);
    expect(await persisted()).toEqual({ role: 'manager' });
  });

  test('a refused choice goes back to the last choice that did save, not to what was there at the start', async () => {
    mount();
    await waitFor(() =>
      expect(radio('Researcher').matches(':disabled')).toBe(false),
    );
    pick('Researcher');
    expect(await screen.findByText('Saved')).toBeTruthy();
    refuse = true;
    pick('Engineer');
    expect((await screen.findByRole('alert')).textContent).toContain(
      'Your saved answers are unchanged.',
    );
    expect(radio('Researcher').checked).toBe(true);
    expect(radio('Engineer').checked).toBe(false);
    expect(await persisted()).toEqual({ role: 'researcher' });
  });

  test('a refused first write is retried by the next choice, which then saves', async () => {
    mount();
    await waitFor(() =>
      expect(radio('Researcher').matches(':disabled')).toBe(false),
    );
    hold = true;
    pick('Researcher');
    await waitFor(() => expect(puts).toHaveLength(1));
    pick('Engineer');
    puts[0].fail();
    await waitFor(() => expect(puts).toHaveLength(2));
    puts[1].release();
    expect(await screen.findByText('Saved')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(await persisted()).toEqual({ role: 'engineer' });
  });

  test('a successful Clear removes the field instead of writing an empty profile', async () => {
    await loader.updateAppConfig({
      userProfile: { role: 'manager', comfort: 'comfortable' },
    });
    mount();
    await waitFor(() => expect(radio('Manager or lead').checked).toBe(true));
    fireEvent.click(screen.getByRole('button', { name: 'Clear answers' }));
    expect(await screen.findByText('Saved')).toBeTruthy();
    expect(finished).toEqual([{ userProfile: null }]);
    expect(await persisted()).toBeUndefined();
    expect(Object.hasOwn(await loader.loadAppConfig(), 'userProfile')).toBe(
      false,
    );
    for (const each of screen.getAllByRole('radio'))
      expect((each as HTMLInputElement).checked).toBe(false);
  });

  test('answers saved before this opened are shown, not blank, once the config arrives', async () => {
    await loader.updateAppConfig({ userProfile: { role: 'researcher' } });
    mount();
    // Nothing can be chosen until the stored answers are known, so a choice
    // can never be written on top of an answer the screen has not seen.
    expect(radio('Engineer').matches(':disabled')).toBe(true);
    await waitFor(() => expect(radio('Researcher').checked).toBe(true));
    expect(radio('Engineer').matches(':disabled')).toBe(false);
  });

  test('the last choice wins across leaving Settings and coming back with a write still out', async () => {
    const view = mount();
    await waitFor(() =>
      expect(radio('Researcher').matches(':disabled')).toBe(false),
    );
    hold = true;
    pick('Researcher');
    await waitFor(() => expect(puts).toHaveLength(1));

    view.leave();
    view.back();
    await waitFor(() =>
      expect(radio('Researcher').matches(':disabled')).toBe(false),
    );
    // The choice still out is what the row shows, and it is not "Saved" yet.
    expect(radio('Researcher').checked).toBe(true);
    expect(screen.queryByText('Saved')).toBeNull();
    expect(screen.getByText('Saving…')).toBeTruthy();

    pick('Engineer');
    // The new mount does not send past the write already out.
    expect(puts).toHaveLength(1);

    puts[0].release();
    await waitFor(() => expect(puts).toHaveLength(2));
    puts[1].release();
    expect(await screen.findByText('Saved')).toBeTruthy();
    expect(await persisted()).toEqual({ role: 'engineer' });
    expect(radio('Engineer').checked).toBe(true);
  });

  test('a refused write still out when Settings was left puts the saved answers back on return', async () => {
    await loader.updateAppConfig({ userProfile: { role: 'manager' } });
    const view = mount();
    await waitFor(() => expect(radio('Manager or lead').checked).toBe(true));
    hold = true;
    pick('Engineer');
    await waitFor(() => expect(puts).toHaveLength(1));
    view.leave();
    view.back();
    puts[0].fail();
    expect((await screen.findByRole('alert')).textContent).toContain(
      'Your saved answers are unchanged.',
    );
    expect(radio('Manager or lead').checked).toBe(true);
    expect(radio('Engineer').checked).toBe(false);
    expect(await persisted()).toEqual({ role: 'manager' });
  });

  test('coming back after a finished write shows the saved answer, not an older read', async () => {
    const view = mount();
    await waitFor(() =>
      expect(radio('Researcher').matches(':disabled')).toBe(false),
    );
    pick('Researcher');
    expect(await screen.findByText('Saved')).toBeTruthy();
    view.leave();
    view.back();
    await waitFor(() => expect(radio('Researcher').checked).toBe(true));
    expect(await persisted()).toEqual({ role: 'researcher' });
  });
});
