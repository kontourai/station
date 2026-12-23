/** @vitest-environment jsdom */

import type { SavedConnection } from '@kontourai/station-connect';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

// The real routes hook, with the Station answering at the fetch boundary.
const state = vi.hoisted(() => ({
  fetch: vi.fn(),
  connection: null as unknown,
  routesPreview: true,
  navigate: vi.fn(),
  input: null as unknown,
  output: {
    id: 'output',
    name: 'Output',
    isSupported: true,
    speaking: false,
    subscribe: () => () => {},
    speak: () => {},
    cancel: () => {},
  },
}));

vi.mock('@kontourai/station-connect', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-connect')>()),
  useConnections: () => ({
    activeConnection: state.connection,
    apiBase: 'http://192.168.50.16:3774',
  }),
}));
vi.mock('@kontourai/station-sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-sdk')>()),
  authenticatedFetch: (url: string, init: RequestInit) =>
    state.fetch(url, init),
}));
vi.mock('../../../contexts/NavigationContext', () => ({
  useNavigation: () => ({ navigate: state.navigate }),
}));
vi.mock('../../../hooks/useDeveloperFeatures', () => ({
  useDeveloperFeatures: () => ({ stationRoutes: state.routesPreview }),
}));
vi.mock('../../../hooks/useSurfaceVisibilityFlags', () => ({
  useSurfaceVisibilityFlags: () => new Set<string>(),
}));
vi.mock('../../../hooks/useFeatureSettings', () => ({
  useFeatureSettings: () => ({ settings: {} }),
}));
vi.mock('../../../contexts/VoiceProviderContext', () => ({
  useOptionalVoiceProviderContext: () => ({
    activeSTT: state.input,
    activeTTS: state.output,
    dictationStatus: 'ready',
  }),
  useVoiceProviderContext: () => ({
    activeSTT: state.input,
    activeTTS: state.output,
  }),
}));

import ChatVoiceCall from '../ChatVoiceCall';
import { secureOrigin } from '../secureConnection';
import { VoiceOrb } from '../VoiceOrb';

const NEEDS_HTTPS =
  'Microphone input needs a secure connection. Open Station over HTTPS.';
const LAN = 'http://192.168.50.16:3774';
const HTTPS = 'https://kontour.python-smelt.ts.net';

const connection = {
  id: 'home',
  name: 'Kontour',
  url: LAN,
  environmentId: 'env-home',
} as SavedConnection;

function answer(routes: { kind: string; url: string }[], status = 200) {
  state.fetch.mockImplementation(
    async () =>
      new Response(JSON.stringify({ environmentId: 'env-home', routes }), {
        status,
      }),
  );
}

function page(children: React.ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  );
}

/** The dimmed microphone a page reached over plain HTTP shows. */
function microphone() {
  page(
    <VoiceOrb
      state="idle"
      supported={false}
      unsupportedReason={NEEDS_HTTPS}
      onStart={vi.fn()}
      onStop={vi.fn()}
    />,
  );
  fireEvent.click(
    screen.getByRole('button', { name: 'Microphone unavailable' }),
  );
  return screen.getByRole('dialog', { name: 'Microphone unavailable' });
}

function insecure(value: boolean | undefined) {
  Object.defineProperty(window, 'isSecureContext', {
    configurable: true,
    value,
  });
}

beforeEach(() => {
  state.fetch.mockReset();
  state.navigate.mockReset();
  state.connection = connection;
  state.routesPreview = true;
  state.input = {
    id: 'webspeech',
    name: 'WebSpeech (Browser)',
    isSupported: false,
    unsupportedReason: NEEDS_HTTPS,
    state: 'idle',
    transcript: '',
    subscribe: () => () => {},
    startListening: () => {},
    stopListening: () => {},
  };
  insecure(false);
  window.history.pushState({}, '', '/projects/demo?dock=open&chat=conv-1#x');
});
afterEach(() => {
  cleanup();
  insecure(undefined);
  window.history.pushState({}, '', '/');
});

test('with an HTTPS address reported, the microphone opens this same page on it', async () => {
  answer([
    { kind: 'lan', url: LAN },
    { kind: 'tailscale', url: 'http://100.77.142.114:3774' },
    { kind: 'tailscale-https', url: HTTPS },
  ]);
  const dialog = microphone();
  const open = await within(dialog).findByRole('link', {
    name: 'Open over HTTPS',
  });
  // The same place on the other address, without the fragment.
  expect(open.getAttribute('href')).toBe(
    `${HTTPS}/projects/demo?dock=open&chat=conv-1`,
  );
  // A plain link the browser follows: no sign-in travels with it.
  expect(open.getAttribute('target')).toBeNull();
  expect(
    within(dialog).getByText(
      'The microphone needs HTTPS. This Station has an HTTPS address, where you sign in again.',
    ),
  ).toBeTruthy();
  expect(within(dialog).queryByText(NEEDS_HTTPS)).toBeNull();
  expect(within(dialog).getAllByRole('link')).toHaveLength(1);
  expect(state.fetch).toHaveBeenCalledExactlyOnceWith(
    `${LAN}/api/system/routes`,
    expect.anything(),
  );
});

// The address is the Station's report, not the app's own. It used to be
// joined to this page's path as text after a `startsWith('https://')` test.
// The routes reader (`parseStationRoutesResponse`) already drops an entry
// that is not a plain origin; `secureOrigin` is the link's own check, and is
// asserted directly here because that reader stands in front of it.
test.each([
  ['a plain origin', HTTPS, HTTPS],
  ['a trailing slash', `${HTTPS}/`, HTTPS],
  ['a path, a query and a fragment', `${HTTPS}/x/y?next=/z#token`, HTTPS],
  ['an explicit default port', `${HTTPS}:443`, HTTPS],
  ['another port', `${HTTPS}:8443`, `${HTTPS}:8443`],
  ['upper-case scheme and host', 'HTTPS://KONTOUR.python-smelt.ts.net', HTTPS],
  // Reads as the Station's host and names another one.
  ['credentials before another host', `${HTTPS}@evil.example`, null],
  ['a user name and password', 'https://station:secret@evil.example/', null],
  ['a user name alone', 'https://station@evil.example/', null],
  ['a scheme that only starts like HTTPS', 'https://', null],
  ['a scheme that only starts like HTTPS, with a host', 'https://:x', null],
  ['an address that is not HTTPS', 'http://evil.example', null],
  ['a script address', 'javascript:alert(1)//https://', null],
  ['a data address', 'data:text/html,https://x', null],
  ['a relative address', '/https://evil.example', null],
  ['nothing', '', null],
])(
  'secureOrigin keeps only the origin of an HTTPS address: %s',
  (_label, reported, expected) => {
    expect(secureOrigin(reported)).toBe(expected);
  },
);

test.each([
  // Reads as the Station's host and names another one.
  ['credentials before another host', `${HTTPS}@evil.example`],
  ['a user name and password', 'https://station:secret@evil.example/'],
  ['a scheme that only starts like HTTPS', 'https://'],
  ['an address that is not HTTPS', 'http://evil.example'],
  ['a script address', 'javascript:alert(1)//https://'],
])(
  'a reported address with %s is not offered as the HTTPS address',
  async (_label, url) => {
    answer([
      { kind: 'lan', url: LAN },
      { kind: 'tailscale-https', url },
    ]);
    const dialog = microphone();
    // The setup link shows the routes were read; no link opens the address.
    await within(dialog).findByRole('link', { name: 'Set up HTTPS' });
    expect(
      within(dialog).queryByRole('link', { name: 'Open over HTTPS' }),
    ).toBeNull();
    for (const link of within(dialog).getAllByRole('link'))
      expect(link.getAttribute('href')).not.toContain('evil.example');
  },
);

test('a refused address is skipped for the next HTTPS one', async () => {
  answer([
    { kind: 'tailscale-https', url: `${HTTPS}@evil.example` },
    { kind: 'tailscale-https', url: HTTPS },
  ]);
  const open = await within(microphone()).findByRole('link', {
    name: 'Open over HTTPS',
  });
  expect(open.getAttribute('href')).toBe(
    `${HTTPS}/projects/demo?dock=open&chat=conv-1`,
  );
});

test('with no HTTPS address reported, the microphone leads to the Routes setup', async () => {
  answer([
    { kind: 'lan', url: LAN },
    { kind: 'tailscale', url: 'http://100.77.142.114:3774' },
  ]);
  const dialog = microphone();
  const setup = await within(dialog).findByRole('link', {
    name: 'Set up HTTPS',
  });
  expect(setup.getAttribute('href')).toBe(
    '/settings?view=devices&highlight=station-routes',
  );
  expect(
    within(dialog).getByText(
      'The microphone needs HTTPS, and this Station reports no HTTPS address yet.',
    ),
  ).toBeTruthy();
  expect(
    within(dialog).queryByRole('link', { name: 'Open over HTTPS' }),
  ).toBeNull();
  fireEvent.click(setup);
  expect(state.navigate).toHaveBeenCalledWith(
    '/settings?view=devices&highlight=station-routes',
  );
  // The explanation closes behind the person on their way to Settings.
  expect(
    screen.queryByRole('dialog', { name: 'Microphone unavailable' }),
  ).toBeNull();
});

test('with no HTTPS address and the Routes settings off, the sentence stays plain', async () => {
  state.routesPreview = false;
  answer([{ kind: 'lan', url: LAN }]);
  const dialog = microphone();
  await waitFor(() => expect(state.fetch).toHaveBeenCalled());
  expect(await within(dialog).findByText(NEEDS_HTTPS)).toBeTruthy();
  // No link into a settings section this device does not show.
  expect(within(dialog).queryByRole('link')).toBeNull();
});

test.each([
  ['an older Station', 404],
  ['a grant that cannot read routes', 403],
  ['a sign-in the Station no longer accepts', 401],
])(
  'when routes cannot be read (%s), the sentence stays plain',
  async (_, status) => {
    answer([{ kind: 'tailscale-https', url: HTTPS }], status);
    const dialog = microphone();
    await waitFor(() => expect(state.fetch).toHaveBeenCalled());
    expect(within(dialog).getByText(NEEDS_HTTPS)).toBeTruthy();
    await waitFor(() => expect(within(dialog).queryByRole('link')).toBeNull());
  },
);

test('an answer from a different Station offers nothing', async () => {
  state.fetch.mockImplementation(
    async () =>
      new Response(
        JSON.stringify({
          environmentId: 'env-other',
          routes: [{ kind: 'tailscale-https', url: 'https://other.ts.net' }],
        }),
      ),
  );
  const dialog = microphone();
  await waitFor(() => expect(state.fetch).toHaveBeenCalled());
  expect(within(dialog).getByText(NEEDS_HTTPS)).toBeTruthy();
  await waitFor(() => expect(within(dialog).queryByRole('link')).toBeNull());
});

test('on a secure page the routes are not asked for', () => {
  insecure(true);
  answer([{ kind: 'tailscale-https', url: HTTPS }]);
  // Another service could still work here, so the microphone offers setup.
  page(
    <VoiceOrb
      state="idle"
      supported={false}
      onStart={vi.fn()}
      onStop={vi.fn()}
    />,
  );
  expect(screen.getByRole('button', { name: 'Set up dictation' })).toBeTruthy();
  expect(within(call()).queryByRole('link', { name: /HTTPS/ })).toBeNull();
  expect(state.fetch).not.toHaveBeenCalled();
});

function call() {
  page(
    <ChatVoiceCall
      agent={{ name: 'Aster', slug: 'aster' }}
      messages={[]}
      busy={false}
      blocked={false}
      onActive={vi.fn()}
      send={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Talk with Aster' }));
  return screen.getByRole('alert');
}

test('Talk offers the same way to HTTPS as the microphone', async () => {
  answer([{ kind: 'tailscale-https', url: HTTPS }]);
  const failure = call();
  const open = await within(failure).findByRole('link', {
    name: 'Open over HTTPS',
  });
  expect(open.getAttribute('href')).toBe(
    `${HTTPS}/projects/demo?dock=open&chat=conv-1`,
  );
  expect(failure.textContent).toContain("Talk can't start");
  // Voice settings cannot change how this page was reached.
  expect(screen.queryByRole('link', { name: 'Voice settings' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Start call' })).toHaveProperty(
    'disabled',
    true,
  );
});

test('Talk leads to the Routes setup when there is no HTTPS address', async () => {
  answer([{ kind: 'lan', url: LAN }]);
  const failure = call();
  expect(
    await within(failure).findByRole('link', { name: 'Set up HTTPS' }),
  ).toBeTruthy();
});

test('Talk keeps its plain sentence, and no dead link, when routes cannot be read', async () => {
  answer([], 404);
  const failure = call();
  await waitFor(() => expect(state.fetch).toHaveBeenCalled());
  expect(failure.textContent).toContain(NEEDS_HTTPS);
  expect(within(failure).queryByRole('link')).toBeNull();
});
