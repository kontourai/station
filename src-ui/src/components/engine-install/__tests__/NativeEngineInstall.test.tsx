// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { NativeEngineInstall } from '../NativeEngineInstall';

let statusData: unknown;
const refetch = vi.fn(async () => undefined);
vi.mock('../../../hooks/useSystemStatus', () => ({
  useSystemStatus: () => ({ data: statusData, refetch }),
}));
const recheck = vi.fn(async () => ({ status: 'rechecked', entries: [] }));
vi.mock('../../../hooks/useACPConnections', () => ({
  recheckACPConnectionRegistry: () => recheck(),
}));
const installer = vi.fn();
vi.mock('../EngineInstallTerminal', () => ({
  EngineInstallTerminal: (props: Record<string, unknown>) => {
    installer(props);
    return (
      <button type="button" onClick={() => (props.onFinished as () => void)()}>
        finish
      </button>
    );
  },
}));

afterEach(() => {
  cleanup();
  installer.mockClear();
  recheck.mockClear();
  refetch.mockClear();
});

const last = () => installer.mock.calls.at(-1)?.[0] as Record<string, unknown>;

test('a program a completed lookup could not find is offered an install', () => {
  statusData = {
    externalEngines: [
      {
        engineId: 'claude',
        detected: false,
        install: { command: 'curl …', docsUrl: 'https://example.test' },
      },
    ],
  };
  render(<NativeEngineInstall engineId="claude" onChecked={vi.fn()} />);
  expect(last()).toMatchObject({
    id: 'claude',
    installNeeded: true,
    installedButFailing: false,
  });
});

test('a program that is there but will not start is not offered an install, and says so', () => {
  statusData = {
    externalEngines: [
      {
        engineId: 'codex',
        detected: true,
        reason: 'missing_prerequisites',
      },
    ],
  };
  render(<NativeEngineInstall engineId="codex" onChecked={vi.fn()} />);
  expect(last()).toMatchObject({
    installNeeded: false,
    installedButFailing: true,
  });
});

test('an engine whose status has not been read, or has no row, is offered nothing', () => {
  statusData = undefined;
  render(<NativeEngineInstall engineId="claude" onChecked={vi.fn()} />);
  expect(last()).toMatchObject({
    installNeeded: false,
    installedButFailing: false,
  });
  cleanup();
  statusData = { externalEngines: [{ engineId: 'other', detected: false }] };
  render(<NativeEngineInstall engineId="claude" onChecked={vi.fn()} />);
  expect(last()).toMatchObject({ installNeeded: false });
});

test('a finished install makes Station look for the program again, then reads the engine again', async () => {
  statusData = {
    externalEngines: [
      { engineId: 'claude', detected: false, install: { command: 'x' } },
    ],
  };
  const checked = vi.fn();
  render(<NativeEngineInstall engineId="claude" onChecked={checked} />);
  fireEvent.click(screen.getByRole('button', { name: 'finish' }));
  await waitFor(() => expect(checked).toHaveBeenCalledTimes(1));
  expect(recheck).toHaveBeenCalledTimes(1);
  expect(refetch).toHaveBeenCalledTimes(1);
  expect(recheck.mock.invocationCallOrder[0]).toBeLessThan(
    refetch.mock.invocationCallOrder[0],
  );
});
