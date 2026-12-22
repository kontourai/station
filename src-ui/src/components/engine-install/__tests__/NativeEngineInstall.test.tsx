// @vitest-environment jsdom
import {
  act,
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
const recheck = vi.fn(
  async (): Promise<
    | {
        observed: true;
        engines: Array<{ engineId: string; detected: boolean }>;
      }
    | { observed: false }
  > => ({ observed: true, engines: [{ engineId: 'claude', detected: false }] }),
);
vi.mock('../../../hooks/useSystemStatus', () => ({
  useSystemStatus: () => ({ data: statusData, refetch }),
  useEngineRecheck: () => recheck,
}));
vi.mock('../../../hooks/useDevicePresentation', () => ({
  useDevicePresentation: () => ({ deviceClass: 'host', hostName: 'Test Host' }),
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
  recheck.mockReset();
  recheck.mockResolvedValue({
    observed: true,
    engines: [{ engineId: 'claude', detected: false }],
  });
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

const lookup = () =>
  last().lookup as {
    looking: boolean;
    couldNotCheck: boolean;
    checkAgain: () => void;
  };

function renderMissingClaude(checked = vi.fn()) {
  statusData = {
    externalEngines: [
      { engineId: 'claude', detected: false, install: { command: 'x' } },
    ],
  };
  render(<NativeEngineInstall engineId="claude" onChecked={checked} />);
  return checked;
}

test('a finished install makes Station look for the program once, and the status is not read again', async () => {
  const checked = renderMissingClaude();
  fireEvent.click(screen.getByRole('button', { name: 'finish' }));
  await waitFor(() => expect(checked).toHaveBeenCalledTimes(1));
  expect(recheck).toHaveBeenCalledTimes(1);
  expect(refetch).not.toHaveBeenCalled();
  // The look saw the engine's lookup complete and the program missing: that is
  // the one answer the view may call "not found".
  expect(lookup()).toMatchObject({ looking: false, couldNotCheck: false });
});

test('while the look runs the view says it is looking, and a second press joins it', async () => {
  let finish: (value: { observed: false }) => void = () => undefined;
  recheck.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const checked = renderMissingClaude();
  fireEvent.click(screen.getByRole('button', { name: 'finish' }));
  await waitFor(() => expect(lookup().looking).toBe(true));
  fireEvent.click(screen.getByRole('button', { name: 'finish' }));
  expect(recheck).toHaveBeenCalledTimes(1);
  finish({ observed: false });
  await waitFor(() => expect(checked).toHaveBeenCalledTimes(1));
});

test.each([
  [
    'a look the host could not make (503, timeout, or retained)',
    { observed: false } as const,
  ],
  [
    'a look that did not complete this engine’s lookup',
    {
      observed: true,
      engines: [{ engineId: 'codex', detected: false }],
    } as const,
  ],
])(
  '%s is a check that could not be made, never a missing program',
  async (_name, result) => {
    recheck.mockResolvedValue(result as never);
    const checked = renderMissingClaude();
    fireEvent.click(screen.getByRole('button', { name: 'finish' }));
    await waitFor(() => expect(checked).toHaveBeenCalledTimes(1));
    expect(lookup()).toMatchObject({ looking: false, couldNotCheck: true });
  },
);

test('a look that rejects is a check that could not be made', async () => {
  recheck.mockRejectedValue(new Error('network'));
  const checked = renderMissingClaude();
  fireEvent.click(screen.getByRole('button', { name: 'finish' }));
  await waitFor(() => expect(checked).toHaveBeenCalledTimes(1));
  expect(lookup().couldNotCheck).toBe(true);
});

test('checking again after a check that could not be made asks again and clears it', async () => {
  recheck.mockResolvedValueOnce({ observed: false });
  const checked = renderMissingClaude();
  fireEvent.click(screen.getByRole('button', { name: 'finish' }));
  await waitFor(() => expect(lookup().couldNotCheck).toBe(true));
  await act(async () => lookup().checkAgain());
  await waitFor(() => expect(checked).toHaveBeenCalledTimes(2));
  expect(recheck).toHaveBeenCalledTimes(2);
  expect(lookup().couldNotCheck).toBe(false);
});

test('Check again in Add clears the notice only after the host checks this engine', async () => {
  statusData = { externalEngines: [] };
  recheck.mockResolvedValueOnce({ observed: false }).mockResolvedValueOnce({
    observed: true,
    engines: [{ engineId: 'codex', detected: true }],
  });
  const checked = vi.fn();
  render(<NativeEngineInstall engineId="claude" addStep onChecked={checked} />);
  const retry = () =>
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
  retry();
  expect((await screen.findByRole('status')).textContent).toContain(
    "couldn't look",
  );
  retry();
  await waitFor(() => expect(checked).toHaveBeenCalledTimes(2));
  expect(screen.getByRole('status').textContent).toContain("couldn't look");
  retry();
  await waitFor(() => expect(checked).toHaveBeenCalledTimes(3));
  expect(screen.queryByRole('status')).toBeNull();
  expect(recheck).toHaveBeenCalledTimes(3);
});
