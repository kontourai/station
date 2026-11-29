/**
 * @vitest-environment jsdom
 */
import { buildUserProfileContextBlock } from '@kontourai/station-contracts/user-profile';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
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

beforeEach(async () => {
  resetAboutYouWritesForTests();
  installFakeStations();
  S = await newStation('http://station.test');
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
  render(
    <QueryClientProvider client={client}>
      <AboutYouSettings />
    </QueryClientProvider>,
  );
}
const radio = (name: string) =>
  screen.getByRole('radio', { name }) as HTMLInputElement;
const ready = () =>
  waitFor(() => expect(radio('Researcher').matches(':disabled')).toBe(false));

describe('Settings › About you', () => {
  test('opens with no answer preselected, says its scope, and has no Save button', async () => {
    mount();
    await ready();
    for (const each of screen.getAllByRole('radio'))
      expect((each as HTMLInputElement).checked).toBe(false);
    expect(screen.getByTestId('about-you-preview-empty')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Clear answers' })).toBeNull();
    expect(
      screen.getByText(
        'Optional. Applies to every chat on Station’s own engine on this Station.',
      ),
    ).toBeTruthy();
    expect(screen.getByText('Station')).toBeTruthy();
  });

  test('saves as you change: each choice is written at once and the row says Saved', async () => {
    mount();
    await ready();
    fireEvent.click(radio('Researcher'));
    expect(screen.getByTestId('about-you-preview').textContent).toBe(
      buildUserProfileContextBlock({ role: 'researcher' }),
    );
    expect(await screen.findByText('Saved')).toBeTruthy();
    expect(await S.persisted()).toEqual({ role: 'researcher' });

    fireEvent.click(radio('I build them'));
    await waitFor(async () =>
      expect(await S.persisted()).toEqual({
        role: 'researcher',
        comfort: 'expert',
      }),
    );
    expect(S.finished).toHaveLength(2);
  });

  test('Clear answers removes the field and empties the choices', async () => {
    await S.loader.updateAppConfig({
      userProfile: { role: 'manager', comfort: 'comfortable' },
    });
    mount();
    await waitFor(() => expect(radio('Manager or lead').checked).toBe(true));
    fireEvent.click(screen.getByRole('button', { name: 'Clear answers' }));
    await waitFor(() => expect(S.finished).toEqual([{ userProfile: null }]));
    for (const each of screen.getAllByRole('radio'))
      expect((each as HTMLInputElement).checked).toBe(false);
    expect(screen.getByTestId('about-you-preview-empty')).toBeTruthy();
  });

  test('a failed save says nothing was saved, on the row', async () => {
    mount();
    await ready();
    S.refuse = true;
    fireEvent.click(radio('Engineer'));
    expect((await screen.findByRole('alert')).textContent).toContain(
      'Nothing was saved.',
    );
    expect(screen.queryByText('Saved')).toBeNull();
  });

  test('says external engines are unaffected', async () => {
    mount();
    await ready();
    expect(
      screen.getByText(/External engines .* build their own context/i),
    ).toBeTruthy();
  });

  test('without a Station and session in view, nothing is read or chosen', () => {
    world.active = undefined;
    mount();
    expect(radio('Researcher').matches(':disabled')).toBe(true);
    expect(S.requests).toHaveLength(0);
  });
});
