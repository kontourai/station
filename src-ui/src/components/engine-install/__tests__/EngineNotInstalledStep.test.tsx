// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import {
  EngineNotInstalledStep,
  InstallItYourself,
} from '../EngineNotInstalledStep';

vi.mock('../../../hooks/useDevicePresentation', () => ({
  useDevicePresentation: () => ({ deviceClass: 'host', hostName: 'Test Host' }),
}));

afterEach(cleanup);

const recipe = { command: 'npm i -g kiro-cli' };
const anotherWay = /Installed it another way\?/;

test("where Station offers its installer, the step keeps the 'installed it another way' line", () => {
  render(
    <EngineNotInstalledStep
      installer={<button type="button">Install on Test Host</button>}
      recipe={recipe}
      onCheckAgain={vi.fn()}
    />,
  );
  expect(screen.getByText(anotherWay)).toBeTruthy();
});

test("where Station can't install the engine, the step does not repeat Check again under 'Install it yourself' (#5881)", () => {
  const view = render(
    <EngineNotInstalledStep
      installer={<InstallItYourself name="Kiro CLI" recipe={recipe} />}
      recipe={recipe}
      onCheckAgain={vi.fn()}
    />,
  );
  expect(
    screen.getByText(
      "Station can't install Kiro CLI from here. Install it yourself, then choose Check again.",
    ),
  ).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Check again' })).toBeTruthy();
  expect(screen.queryByText(anotherWay)).toBeNull();

  // The installer becomes available (a later read): the line returns.
  view.rerender(
    <EngineNotInstalledStep
      installer={<button type="button">Install on Test Host</button>}
      recipe={recipe}
      onCheckAgain={vi.fn()}
    />,
  );
  expect(screen.getByText(anotherWay)).toBeTruthy();
});
