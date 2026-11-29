/**
 * @vitest-environment jsdom
 */
import { buildUserProfileContextBlock } from '@kontourai/station-contracts/user-profile';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const config = vi.hoisted(() => ({
  current: undefined as unknown,
  updateConfig: vi.fn(),
}));
vi.mock('../../../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: 'http://station.test' }),
}));
vi.mock('../../../contexts/ConfigContext', () => ({
  useConfig: () => config.current,
  useConfigSnapshot: () => ({ config: config.current, dataUpdatedAt: 1 }),
  useConfigActions: () => ({ updateConfig: config.updateConfig }),
}));

import { resetAboutYouWritesForTests } from '../about-you-writes';
import { AboutYouSettings } from '../AboutYouSettings';

beforeEach(() => {
  resetAboutYouWritesForTests();
  config.current = {};
  config.updateConfig.mockReset();
  config.updateConfig.mockResolvedValue(undefined);
});
afterEach(cleanup);

describe('Settings › About you', () => {
  test('opens with no answer preselected, says its scope, and has no Save button', () => {
    render(<AboutYouSettings />);
    for (const radio of screen.getAllByRole('radio'))
      expect((radio as HTMLInputElement).checked).toBe(false);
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
    render(<AboutYouSettings />);
    fireEvent.click(screen.getByRole('radio', { name: 'Researcher' }));
    expect(screen.getByTestId('about-you-preview').textContent).toBe(
      buildUserProfileContextBlock({ role: 'researcher' }),
    );
    await waitFor(() =>
      expect(config.updateConfig).toHaveBeenLastCalledWith({
        userProfile: { role: 'researcher' },
      }),
    );
    expect(await screen.findByText('Saved')).toBeTruthy();

    fireEvent.click(screen.getByRole('radio', { name: 'I build them' }));
    await waitFor(() =>
      expect(config.updateConfig).toHaveBeenLastCalledWith({
        userProfile: { role: 'researcher', comfort: 'expert' },
      }),
    );
    expect(config.updateConfig).toHaveBeenCalledTimes(2);
  });

  test('Clear answers clears the field (null, not an empty profile) and empties the choices', async () => {
    config.current = {
      userProfile: { role: 'manager', comfort: 'comfortable' },
    };
    render(<AboutYouSettings />);
    expect(
      (
        screen.getByRole('radio', {
          name: 'Manager or lead',
        }) as HTMLInputElement
      ).checked,
    ).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Clear answers' }));
    await waitFor(() =>
      expect(config.updateConfig).toHaveBeenCalledWith({ userProfile: null }),
    );
    for (const radio of screen.getAllByRole('radio'))
      expect((radio as HTMLInputElement).checked).toBe(false);
    expect(screen.getByTestId('about-you-preview-empty')).toBeTruthy();
  });

  test('a failed save says nothing was saved, on the row', async () => {
    config.updateConfig.mockRejectedValue(new Error('offline'));
    render(<AboutYouSettings />);
    fireEvent.click(screen.getByRole('radio', { name: 'Engineer' }));
    expect((await screen.findByRole('alert')).textContent).toContain(
      'Nothing was saved.',
    );
    expect(screen.queryByText('Saved')).toBeNull();
  });

  test('says external engines are unaffected', () => {
    render(<AboutYouSettings />);
    expect(
      screen.getByText(/External engines .* build their own context/i),
    ).toBeTruthy();
  });
});
