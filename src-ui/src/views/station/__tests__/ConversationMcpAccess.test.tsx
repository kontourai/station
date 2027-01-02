// @vitest-environment jsdom
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import ConversationMcpAccess from '../ConversationMcpAccess';

const state = vi.hoisted(() => ({
  base: 'http://127.0.0.1:47820',
  authorityKey: 'first',
  current: true,
  copy: vi.fn(),
  desktop: false,
  invoke: vi.fn(),
}));
vi.mock('../../../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: state.base }),
  useHostRequestAuthorityScope: () => ({
    apiBase: state.base,
    authorityKey: state.authorityKey,
    isCurrent: () => state.current,
  }),
}));
vi.mock('../../../platform/PlatformProfileContext', () => ({
  usePlatformProfile: () => ({ isDesktop: state.desktop }),
}));
vi.mock('../../../platform/native/tauriInvoke', () => ({
  invokeTauri: state.invoke,
  loadTauriChannel: async () => class {},
}));
vi.mock('../../../lib/clipboard', () => ({ copyToClipboard: state.copy }));

const toggle = { name: /Use Station in another app/ };
const setup = () => screen.getByRole('button', toggle);
beforeEach(() => {
  state.copy.mockReset().mockResolvedValue(true);
  state.base = 'http://127.0.0.1:47820';
  state.authorityKey = 'first';
  state.current = true;
  state.desktop = false;
  state.invoke.mockReset();
});

it('copies local pairing and JSON, preserving the draft on collapse and resetting control on rename', async () => {
  render(<ConversationMcpAccess local />);
  fireEvent.click(setup());
  await screen.findByLabelText('Connection name');
  fireEvent.click(screen.getByRole('button', { name: 'Copy pairing command' }));
  expect(state.copy).toHaveBeenCalledWith(
    'station stations add mcp-47820 "http://127.0.0.1:47820" --pair --read-only --device-name=mcp-47820',
  );
  fireEvent.click(screen.getByRole('button', { name: 'Copy arguments' }));
  expect(state.copy).toHaveBeenCalledWith(
    'mcp-clients\nserve\n--station=mcp-47820\n--access=read-only',
  );
  fireEvent.click(screen.getByRole('radio', { name: /Control/ }));
  expect(screen.getByText(/After pairing, set access/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Copy arguments' }));
  expect(state.copy).toHaveBeenLastCalledWith(
    expect.stringContaining('--access=control'),
  );
  const name = screen.getByLabelText('Connection name');
  fireEvent.change(name, { target: { value: 'unsafe; invalid' } });
  expect(
    screen.queryByRole('button', { name: 'Copy pairing command' }),
  ).toBeNull();
  fireEvent.change(name, { target: { value: 'editor' } });
  fireEvent.click(setup());
  expect(screen.queryByLabelText('Connection name')).toBeNull();
  fireEvent.click(setup());
  expect(await screen.findByDisplayValue('editor')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'JSON configuration' }));
  fireEvent.click(screen.getByRole('button', { name: 'Copy JSON' }));
  expect(JSON.parse(state.copy.mock.lastCall?.[0])).toEqual({
    mcpServers: {
      station_editor: {
        command: 'station',
        args: [
          'mcp-clients',
          'serve',
          '--station=editor',
          '--access=read-only',
        ],
      },
    },
  });
  state.copy.mockResolvedValue(false);
  fireEvent.click(screen.getByRole('button', { name: 'Copy arguments' }));
  expect(await screen.findByText('Select the text to copy it')).toBeTruthy();
});

it('drops control when the Station changes, includes only distinct peers and refuses remote HTTP', async () => {
  const view = render(<ConversationMcpAccess local />);
  fireEvent.click(setup());
  fireEvent.click(await screen.findByRole('radio', { name: /Control/ }));
  state.base = 'https://other.example.test';
  view.rerender(<ConversationMcpAccess local={false} />);
  fireEvent.click(setup());
  await screen.findByLabelText('Connection name');
  fireEvent.click(screen.getByRole('button', { name: 'Copy pairing command' }));
  expect(state.copy).toHaveBeenLastCalledWith(
    'station stations add mcp-other-example-test "https://other.example.test" --pair --read-only --device-name=mcp-other-example-test',
  );
  const more = screen.getByLabelText(/Other paired Stations/);
  fireEvent.change(more, { target: { value: 'nightly, NIGHTLY' } });
  expect(screen.queryByRole('button', { name: 'Copy arguments' })).toBeNull();
  fireEvent.change(more, { target: { value: 'nightly, desktop-win' } });
  fireEvent.click(screen.getByRole('button', { name: 'Copy arguments' }));
  expect(state.copy).toHaveBeenLastCalledWith(
    'mcp-clients\nserve\n--station=mcp-other-example-test\n--access=read-only\n--include=nightly:read-only\n--include=desktop-win:read-only',
  );
  state.base = 'http://other.example.test';
  view.rerender(<ConversationMcpAccess local={false} />);
  expect(screen.queryByRole('button', toggle)).toBeNull();
});

it('clears the open setup when the account changes on the same Station', async () => {
  const view = render(<ConversationMcpAccess local />);
  fireEvent.click(setup());
  fireEvent.click(await screen.findByRole('radio', { name: /Control/ }));
  state.authorityKey = 'second';
  view.rerender(<ConversationMcpAccess local />);
  expect(screen.queryByLabelText('Connection name')).toBeNull();
  fireEvent.click(setup());
  fireEvent.click(
    await screen.findByRole('button', { name: 'Copy arguments' }),
  );
  expect(await screen.findByText('Copied')).toBeTruthy();
  expect(state.copy).toHaveBeenLastCalledWith(
    expect.stringContaining('--access=read-only'),
  );
});

it('hides pairing commands as soon as the active credential goes stale', () => {
  const view = render(<ConversationMcpAccess local />);
  fireEvent.click(setup());
  expect(
    screen.getByRole('button', { name: 'Copy pairing command' }),
  ).toBeTruthy();
  state.current = false;
  view.rerender(<ConversationMcpAccess local />);
  expect(
    screen.queryByRole('button', { name: 'Copy pairing command' }),
  ).toBeNull();
  expect(screen.queryByRole('button', toggle)).toBeNull();
});

const nightly = {
  root: '/Users/example/Custom Home',
  command: '/Applications/Station Nightly.app/Contents/MacOS/station-node',
  script:
    '/Applications/Station Nightly.app/Contents/Resources/dist-server/station-mcp.js',
};

it('pairs through the desktop host and copies the installed paths as single arguments without a CLI', async () => {
  state.desktop = true;
  let approve!: (launch: typeof nightly) => void;
  const pairing = new Promise<typeof nightly>((resolve) => {
    approve = resolve;
  });
  state.invoke
    .mockResolvedValueOnce(nightly)
    .mockImplementationOnce((_command, { onNumber }) => {
      onNumber.onmessage('123456');
      onNumber.onmessage('private-details');
      return pairing;
    });
  render(<ConversationMcpAccess local />);
  expect(state.invoke).not.toHaveBeenCalled();
  fireEvent.click(setup());
  fireEvent.click(await screen.findByRole('button', { name: 'Pair this app' }));
  expect(await screen.findByText(/123\s*456/)).toBeTruthy();
  expect(screen.queryByText(/private-details/)).toBeNull();
  expect(state.invoke).toHaveBeenLastCalledWith('station_conversation_mcp', {
    station: state.base,
    profile: 'mcp-47820',
    onNumber: expect.anything(),
  });
  expect(screen.getByLabelText('Connection name')).toHaveProperty(
    'disabled',
    true,
  );
  await act(async () => approve(nightly));
  expect(await screen.findByText(/Paired with read-only/)).toBeTruthy();
  expect(screen.queryByText(/123\s*456/)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Copy command' }));
  expect(state.copy).toHaveBeenLastCalledWith(nightly.command);
  fireEvent.click(screen.getByRole('button', { name: 'Copy arguments' }));
  expect(state.copy).toHaveBeenLastCalledWith(
    [
      nightly.script,
      'serve',
      state.base,
      nightly.root,
      '--station=mcp-47820',
      '--access=read-only',
    ].join('\n'),
  );
  fireEvent.click(screen.getByRole('radio', { name: /Control/ }));
  fireEvent.change(screen.getByLabelText(/Other paired Stations/), {
    target: { value: 'peer' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'JSON configuration' }));
  fireEvent.click(screen.getByRole('button', { name: 'Copy JSON' }));
  expect(JSON.parse(state.copy.mock.lastCall?.[0])).toEqual({
    mcpServers: {
      'station_mcp-47820': {
        command: nightly.command,
        args: [
          nightly.script,
          'serve',
          state.base,
          nightly.root,
          '--station=mcp-47820',
          '--access=control',
          '--include=peer:read-only',
        ],
      },
    },
  });
  fireEvent.click(screen.getByRole('button', { name: /Use Station CLI/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Copy arguments' }));
  expect(await screen.findByText('Copied')).toBeTruthy();
  expect(state.copy).toHaveBeenLastCalledWith(
    'mcp-clients\nserve\n--station=mcp-47820\n--access=read-only',
  );
});

it('keeps Windows paths intact and distinguishes an existing name from a refused pairing', async () => {
  state.desktop = true;
  const command = String.raw`C:\Program Files\Station\station-node.exe`;
  state.invoke
    .mockResolvedValueOnce({
      command,
      root: String.raw`C:\Users\Example\.station`,
      script: String.raw`C:\Program Files\Station\dist-server\station-mcp.js`,
    })
    .mockRejectedValueOnce('exists')
    .mockRejectedValueOnce('private-details');
  render(<ConversationMcpAccess local />);
  fireEvent.click(setup());
  fireEvent.click(await screen.findByRole('button', { name: 'Copy command' }));
  expect(state.copy).toHaveBeenLastCalledWith(command);
  expect(
    screen.getByText(/Disconnect this MCP server before updating/),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Pair this app' }));
  expect(await screen.findByText(/already saved/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText('Connection name'), {
    target: { value: 'other' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Pair this app' }));
  expect(await screen.findByText(/Pairing did not complete/)).toBeTruthy();
  expect(screen.queryByText(/private-details/)).toBeNull();
});

it.each([
  null,
  { ...nightly, root: '../profile' },
  { ...nightly, script: './dist-server/station-mcp.js' },
  { ...nightly, command: '/other\n/station-node' },
])(
  'offers CLI setup if the host has no usable installation (%j)',
  async (launch) => {
    state.desktop = true;
    state.invoke.mockResolvedValueOnce(launch);
    render(<ConversationMcpAccess local />);
    fireEvent.click(setup());
    expect(
      await screen.findByRole('button', { name: 'Copy pairing command' }),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Pair this app' })).toBeNull();
  },
);
