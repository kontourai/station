/**
 * @vitest-environment jsdom
 *
 * About you at the fetch boundary: the real SDK transport talks to fake
 * Stations whose `/config/app` sanitizes and persists through the real config
 * loader, with each PUT or GET held or refused on demand. What these prove is
 * what is on disk, not what the radios show.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  authorityFor,
  type FakeStation,
  installFakeStations,
  newStation,
  removeFakeStations,
  world,
} from './aboutYouFixture';

vi.mock('../../../contexts/ApiBaseContext', async () => {
  const { world } = await import('./aboutYouFixture');
  return { useHostRequestAuthorityScope: () => world.active };
});

import { AboutYouSettings } from '../AboutYouSettings';
import { resetAboutYouWritesForTests } from '../about-you-writes';

let S: FakeStation;
let loader: FakeStation['loader'];
let puts: FakeStation['puts'];
let finished: FakeStation['finished'];
const persisted = () => S.persisted();

beforeEach(async () => {
  resetAboutYouWritesForTests();
  installFakeStations();
  S = await newStation('http://station.test');
  loader = S.loader;
  puts = S.puts;
  finished = S.finished;
  world.active = authorityFor(S);
});
afterEach(() => {
  cleanup();
  removeFakeStations();
});

function mount() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  // A new element each time, so a re-render is not skipped as unchanged.
  const tree = () => (
    <QueryClientProvider client={client}>
      <AboutYouSettings />
    </QueryClientProvider>
  );
  let view = render(tree());
  return {
    client,
    // Leaving Settings and coming back: the same QueryClient, a new mount.
    leave: () => view.unmount(),
    back: () => {
      view = render(tree());
    },
    // The Station or session in view changed: render again with what is now active.
    rerender: () => view.rerender(tree()),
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
    S.hold = true;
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
    S.hold = true;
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
    S.hold = true;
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
    S.refuse = true;
    fireEvent.click(screen.getByRole('button', { name: 'Clear answers' }));
    expect(
      await screen.findByText(
        /^That answer wasn’t saved\..* Your saved answers are unchanged\.$/,
      ),
    ).toBeTruthy();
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
    S.refuse = true;
    pick('Engineer');
    expect(
      await screen.findByText(
        /^That answer wasn’t saved\..* Your saved answers are unchanged\.$/,
      ),
    ).toBeTruthy();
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
    S.refuse = true;
    pick('Engineer');
    expect(
      await screen.findByText(
        /^That answer wasn’t saved\..* Your saved answers are unchanged\.$/,
      ),
    ).toBeTruthy();
    expect(radio('Researcher').checked).toBe(true);
    expect(radio('Engineer').checked).toBe(false);
    expect(await persisted()).toEqual({ role: 'researcher' });
  });

  test('a refused first write is retried by the next choice, which then saves', async () => {
    mount();
    await waitFor(() =>
      expect(radio('Researcher').matches(':disabled')).toBe(false),
    );
    S.hold = true;
    pick('Researcher');
    await waitFor(() => expect(puts).toHaveLength(1));
    pick('Engineer');
    puts[0].fail();
    await waitFor(() => expect(puts).toHaveLength(2));
    puts[1].release();
    expect(await screen.findByText('Saved')).toBeTruthy();
    expect(screen.queryByText(/wasn’t saved/)).toBeNull();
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
    // Nothing can be chosen until the stored answers are known (the questions
    // are not drawn yet), so a choice can never be written on top of an answer
    // the screen has not seen.
    expect(screen.queryByRole('radio')).toBeNull();
    await waitFor(() => expect(radio('Researcher').checked).toBe(true));
    expect(radio('Engineer').matches(':disabled')).toBe(false);
  });

  test('the last choice wins across leaving Settings and coming back with a write still out', async () => {
    const view = mount();
    await waitFor(() =>
      expect(radio('Researcher').matches(':disabled')).toBe(false),
    );
    S.hold = true;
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
    S.hold = true;
    pick('Engineer');
    await waitFor(() => expect(puts).toHaveLength(1));
    view.leave();
    view.back();
    puts[0].fail();
    expect(
      await screen.findByText(
        /^That answer wasn’t saved\..* Your saved answers are unchanged\.$/,
      ),
    ).toBeTruthy();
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

describe('About you › one Station and one session at a time', () => {
  const putsTo = (station: FakeStation) =>
    station.requests.filter((request) => request.method === 'PUT');
  const ready = () =>
    waitFor(() => expect(radio('Researcher').matches(':disabled')).toBe(false));

  test("Station A's queued answer is never sent to Station B or anywhere else", async () => {
    const B = await newStation('http://b.test');
    const authorityB = authorityFor(B);
    const view = mount();
    await ready();
    S.hold = true;
    pick('Researcher');
    await waitFor(() => expect(puts).toHaveLength(1));
    pick('Engineer'); // queued behind the write already out on A

    // The person switches to Station B and saves an answer there.
    world.active = authorityB;
    view.rerender();
    await ready();
    expect(radio('Engineer').checked).toBe(false); // A's choice is not shown on B
    pick('Manager or lead');
    expect(await screen.findByText('Saved')).toBeTruthy();
    expect(await B.persisted()).toEqual({ role: 'manager' });

    // A's held write lands; its queued Engineer has nowhere to go.
    puts[0].release();
    await waitFor(() => expect(finished).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(putsTo(S)).toHaveLength(1);
    expect(putsTo(B).map((request) => request.body)).toEqual([
      { userProfile: { role: 'manager' } },
    ]);
    expect(await S.persisted()).toEqual({ role: 'researcher' });
    expect(await B.persisted()).toEqual({ role: 'manager' });
    expect(radio('Manager or lead').checked).toBe(true);
  });

  test('signing out mid-write sends nothing more, and the next session starts clean', async () => {
    const view = mount();
    await ready();
    S.hold = true;
    pick('Researcher');
    await waitFor(() => expect(puts).toHaveLength(1));
    pick('Engineer');

    world.active = undefined; // signed out
    view.rerender();
    expect(screen.queryByRole('radio')).toBeNull();
    puts[0].release();
    await waitFor(() => expect(finished).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(putsTo(S)).toHaveLength(1);

    // Another session on the same Station: its own read, no inherited "Saved".
    S.hold = false;
    world.active = authorityFor(S, 'session-2');
    view.rerender();
    await ready();
    expect(radio('Researcher').checked).toBe(true); // what the Station holds
    expect(screen.queryByText('Saved')).toBeNull();
    expect(screen.queryByText('Saving…')).toBeNull();
    expect(putsTo(S)).toHaveLength(1);
  });

  test("a replaced session does not show the previous session's answer or Saved", async () => {
    const view = mount();
    await ready();
    pick('Researcher');
    expect(await screen.findByText('Saved')).toBeTruthy();

    // Same Station, a different credential: the old session's state is not inherited.
    S.holdReads = true;
    world.active = authorityFor(S, 'session-2');
    view.rerender();
    expect(screen.queryByRole('radio')).toBeNull();
    expect(screen.queryByText('Saved')).toBeNull();
    await waitFor(() => expect(S.reads).toHaveLength(1));
    S.reads[0].release();
    await ready();
    expect(screen.queryByText('Saved')).toBeNull();
  });

  test('a read issued before an acknowledged write is discarded when it arrives after it', async () => {
    const view = mount();
    await ready();
    S.holdReads = true;
    view.leave();
    view.back(); // issues a read that will answer with what disk holds now: nothing
    await waitFor(() => expect(S.reads).toHaveLength(1));

    pick('Engineer');
    expect(await screen.findByText('Saved')).toBeTruthy();
    expect(await persisted()).toEqual({ role: 'engineer' });

    await act(async () => {
      S.reads[0].release();
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    // The late answer describes the state before the write, so it is not adopted.
    expect(radio('Engineer').checked).toBe(true);
    expect(screen.getByText('Saved')).toBeTruthy();
    // The next edit keeps the role the Station holds.
    pick('I build them');
    await waitFor(() => expect(finished).toHaveLength(2));
    expect(finished[1]).toEqual({
      userProfile: { role: 'engineer', comfort: 'expert' },
    });
    expect(await persisted()).toEqual({ role: 'engineer', comfort: 'expert' });
  });

  test('a read that changes what is shown clears an earlier Saved', async () => {
    const view = mount();
    await ready();
    pick('Researcher');
    expect(await screen.findByText('Saved')).toBeTruthy();
    // Changed elsewhere, then read on the next open.
    await loader.updateAppConfig({ userProfile: { role: 'manager' } });
    view.leave();
    view.back();
    await waitFor(() => expect(radio('Manager or lead').checked).toBe(true));
    expect(screen.queryByText('Saved')).toBeNull();
  });

  test('a failed read says so and can be tried again', async () => {
    S.refuseReads = true;
    mount();
    expect((await screen.findByRole('alert')).textContent).toContain(
      'Station could not read your answers',
    );
    // Station does not know what is stored, so the questions are not drawn,
    // and nothing claims "Nothing selected".
    expect(screen.queryByRole('radio')).toBeNull();
    expect(screen.queryByTestId('about-you-preview-empty')).toBeNull();
    S.refuseReads = false;
    // The section's own Retry is a plain, enabled Button, outside any
    // disabled container, and it asks the Station again.
    const retry = screen.getByRole('button', {
      name: 'Retry',
    }) as HTMLButtonElement;
    expect(retry.matches(':disabled')).toBe(false);
    const readsBefore = S.requests.filter(
      (request) => request.method === 'GET',
    ).length;
    fireEvent.click(retry);
    await ready();
    expect(
      S.requests.filter((request) => request.method === 'GET').length,
    ).toBeGreaterThan(readsBefore);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  });
});
