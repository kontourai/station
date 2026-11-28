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
vi.mock('../../../contexts/ConfigContext', () => ({
  useConfig: () => config.current,
  useConfigActions: () => ({ updateConfig: config.updateConfig }),
}));

import { AboutYouSettings } from '../AboutYouSettings';

beforeEach(() => {
  config.current = {};
  config.updateConfig.mockReset();
  config.updateConfig.mockResolvedValue(undefined);
});
afterEach(cleanup);

describe('Settings › About you', () => {
  test('opens with no answer preselected and says it adds nothing', () => {
    render(<AboutYouSettings />);
    for (const radio of screen.getAllByRole('radio'))
      expect((radio as HTMLInputElement).checked).toBe(false);
    expect(screen.getByTestId('about-you-preview-empty')).toBeTruthy();
    expect(
      (screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
  });

  test('shows the exact block the server injects and saves only what was answered', async () => {
    render(<AboutYouSettings />);
    fireEvent.click(screen.getByRole('radio', { name: 'Researcher' }));
    expect(screen.getByTestId('about-you-preview').textContent).toBe(
      buildUserProfileContextBlock({ role: 'researcher' }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(config.updateConfig).toHaveBeenCalledWith({
        userProfile: { role: 'researcher' },
      }),
    );
    expect(await screen.findByText('Saved.')).toBeTruthy();
  });

  test('restores saved answers, and clearing nothing writes nothing', () => {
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
    expect(config.updateConfig).not.toHaveBeenCalled();
  });

  test('a failed save says nothing was saved', async () => {
    config.updateConfig.mockRejectedValue(new Error('offline'));
    render(<AboutYouSettings />);
    fireEvent.click(screen.getByRole('radio', { name: 'Engineer' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect((await screen.findByRole('alert')).textContent).toContain(
      'Nothing was saved.',
    );
  });

  test('says external engines are unaffected', () => {
    render(<AboutYouSettings />);
    expect(
      screen.getByText(/External engines .* build their own context/i),
    ).toBeTruthy();
  });
});
