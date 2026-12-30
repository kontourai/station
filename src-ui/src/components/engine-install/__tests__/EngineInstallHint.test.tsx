// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';

vi.mock('../../../platform/openExternalLink', () => ({
  openExternalLink: vi.fn(async () => undefined),
}));

import { EngineInstallHint } from '../EngineInstallHint';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

test('looks once after the person left for the install guide, not on every return', async () => {
  vi.useFakeTimers();
  const look = vi.fn();
  const hint = (checking: boolean) => (
    <EngineInstallHint
      name="Goose"
      recipe={{ docsUrl: 'https://goose.example.test/install' }}
      devicePresentation={undefined}
      onCheckAgain={look}
      checking={checking}
    />
  );
  const { rerender } = render(hint(false));
  const comeBack = async () => {
    window.dispatchEvent(new Event('focus'));
    await vi.advanceTimersByTimeAsync(5_000);
  };

  await comeBack();
  expect(look).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole('link', { name: 'Goose install guide' }));
  // A look that is running already does not use the return up.
  rerender(hint(true));
  await comeBack();
  expect(look).not.toHaveBeenCalled();
  rerender(hint(false));
  await comeBack();
  await comeBack();
  expect(look).toHaveBeenCalledTimes(1);

  fireEvent.click(screen.getByRole('link', { name: 'Goose install guide' }));
  await comeBack();
  expect(look).toHaveBeenCalledTimes(2);
});
