/** @vitest-environment jsdom */

import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, test, vi } from 'vitest';
import { PaneHeadSlotsContext } from '../../../workspace-panes/PaneHeadSlots';
import { CodingTerminalPanel } from '../CodingTerminalPanel';

vi.mock('../../acp-connections/ACPChatPanel', () => ({
  ACPChatPanel: () => <div>Agent chat</div>,
}));
vi.mock('../TerminalPanel', () => ({
  TerminalPanel: ({ terminalId }: { terminalId: string }) => (
    <div>Terminal {terminalId}</div>
  ),
}));

function renderPane(
  overrides: Partial<React.ComponentProps<typeof CodingTerminalPanel>> = {},
) {
  const props: React.ComponentProps<typeof CodingTerminalPanel> = {
    presentation: 'pane',
    terminalOpen: true,
    tabs: [
      { id: 'one', type: 'shell', label: 'Shell 1' },
      { id: 'two', type: 'shell', label: 'Shell 2' },
    ],
    activeTabId: 'one',
    editingTabId: null,
    onSelectTab: vi.fn(),
    onStartRename: vi.fn(),
    onFinishRename: vi.fn(),
    onCancelRename: vi.fn(),
    onCloseTab: vi.fn(),
    onToggleTabMode: vi.fn(),
    canTogglePTY: () => false,
    onOpenNewTerminal: vi.fn(),
    projectSlug: 'demo',
    workingDir: '/workspace',
    ...overrides,
  };
  render(<CodingTerminalPanel {...props} />);
  return props;
}

test('uses a host-compatible tablist with roving keyboard focus and separate close controls', () => {
  const props = renderPane();
  const first = screen.getByRole('tab', { name: 'Shell 1' });
  const second = screen.getByRole('tab', { name: 'Shell 2' });

  expect(first.getAttribute('aria-selected')).toBe('true');
  expect(second.getAttribute('aria-selected')).toBe('false');
  expect(screen.queryByTitle(/Hide terminal/)).toBeNull();

  first.focus();
  fireEvent.keyDown(first, { key: 'ArrowRight' });
  expect(props.onSelectTab).toHaveBeenCalledWith('two');
  expect(document.activeElement).toBe(second);

  fireEvent.click(screen.getByRole('button', { name: 'Close Shell 1' }));
  expect(props.onCloseTab).toHaveBeenCalledWith('one');
});

test('in a host that draws its head, the tab strip joins the head row and the pane draws no bar of its own (#3046 round)', () => {
  const leading = document.createElement('div');
  document.body.append(leading);
  try {
    const props = {
      presentation: 'pane' as const,
      terminalOpen: true,
      tabs: [{ id: 'one', type: 'shell' as const, label: 'Shell 1' }],
      activeTabId: 'one',
      editingTabId: null,
      onSelectTab: vi.fn(),
      onStartRename: vi.fn(),
      onFinishRename: vi.fn(),
      onCancelRename: vi.fn(),
      onCloseTab: vi.fn(),
      onToggleTabMode: vi.fn(),
      canTogglePTY: () => false,
      onOpenNewTerminal: vi.fn(),
      projectSlug: 'demo',
      workingDir: '/workspace',
    };
    const { container } = render(
      <PaneHeadSlotsContext.Provider value={{ leading, trailing: null }}>
        <CodingTerminalPanel {...props} />
      </PaneHeadSlotsContext.Provider>,
    );
    expect(container.querySelector('.coding-layout__terminal-bar')).toBeNull();
    // One terminal draws no strip (#3047): its controls join the head row.
    expect(within(leading).queryByRole('tablist')).toBeNull();
    expect(within(leading).queryByRole('tab')).toBeNull();
    expect(within(leading).getByTitle('New terminal')).toBeTruthy();
    expect(
      within(leading).getByRole('button', { name: 'Close Shell 1' }),
    ).toBeTruthy();
  } finally {
    leading.remove();
  }
});

test('in a host’s head with no terminal yet, the strip offers no "+": the empty state’s own button says it', () => {
  const leading = document.createElement('div');
  document.body.append(leading);
  try {
    render(
      <PaneHeadSlotsContext.Provider value={{ leading, trailing: null }}>
        <CodingTerminalPanel
          presentation="pane"
          terminalOpen
          tabs={[]}
          activeTabId=""
          editingTabId={null}
          onSelectTab={vi.fn()}
          onStartRename={vi.fn()}
          onFinishRename={vi.fn()}
          onCancelRename={vi.fn()}
          onCloseTab={vi.fn()}
          onToggleTabMode={vi.fn()}
          canTogglePTY={() => false}
          onOpenNewTerminal={vi.fn()}
          projectSlug="demo"
          workingDir="/workspace"
        />
      </PaneHeadSlotsContext.Provider>,
    );
    expect(within(leading).queryByTitle('New terminal')).toBeNull();
    expect(screen.getByRole('button', { name: '+ New Terminal' })).toBeTruthy();
  } finally {
    leading.remove();
  }
});

test('an inactive tab is its icon, named and tipped with its label; the active tab shows its label (#3047)', () => {
  renderPane();
  const active = screen.getByRole('tab', { name: 'Shell 1' });
  const inactive = screen.getByRole('tab', { name: 'Shell 2' });
  expect(active.getAttribute('title')).toBeNull();
  expect(inactive.getAttribute('title')).toBe('Shell 2');
  // Both keep their label in the markup; the stylesheet shows only the
  // active one's (measured in coding-terminal-tabs.chromium.test.tsx).
  expect(
    active.querySelector('.coding-layout__terminal-tab-label')?.textContent,
  ).toBe('Shell 1');
  expect(inactive.classList).not.toContain(
    'coding-layout__terminal-tab--active',
  );
});

test('one terminal draws no tab strip: its status, mode toggle and close stay, named for it (#3047)', () => {
  const props = renderPane({
    tabs: [
      {
        id: 'agent',
        type: 'agent',
        label: 'Agent: code',
        agentSlug: 'code',
        mode: 'terminal',
      },
    ],
    activeTabId: 'agent',
    canTogglePTY: () => true,
  });
  expect(screen.queryByRole('tablist')).toBeNull();
  expect(screen.queryByRole('tab')).toBeNull();
  expect(screen.queryByRole('tabpanel')).toBeNull();
  fireEvent.click(
    screen.getByRole('button', { name: 'Switch Agent: code to Chat UI' }),
  );
  expect(props.onToggleTabMode).toHaveBeenCalledWith('agent');
  fireEvent.click(screen.getByRole('button', { name: 'Close Agent: code' }));
  expect(props.onCloseTab).toHaveBeenCalledWith('agent');
  expect(screen.getByRole('button', { name: 'New terminal' })).toBeTruthy();
});

test('one script terminal still says how its run went', () => {
  renderPane({
    tabs: [
      {
        id: 'lint',
        type: 'script',
        label: 'lint',
        status: 'exited',
        exitCode: 0,
      },
    ],
    activeTabId: 'lint',
  });
  expect(screen.queryByRole('tab')).toBeNull();
  expect(screen.getByText('Exit 0')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Close lint' })).toBeTruthy();
});

test('a re-render while a lone terminal is being renamed keeps what was typed (#3047)', async () => {
  const user = userEvent.setup();
  const props = {
    presentation: 'pane' as const,
    terminalOpen: true,
    tabs: [{ id: 'one', type: 'shell' as const, label: 'Shell 1' }],
    activeTabId: 'one',
    editingTabId: 'one',
    onStartRename: vi.fn(),
    onFinishRename: vi.fn(),
    onCancelRename: vi.fn(),
    onCloseTab: vi.fn(),
    onToggleTabMode: vi.fn(),
    canTogglePTY: () => false,
    onOpenNewTerminal: vi.fn(),
    projectSlug: 'demo',
    workingDir: '/workspace',
  };
  // Each render passes new callbacks and a new tab list, as a sessions poll
  // re-rendering the pane does.
  const view = render(
    <CodingTerminalPanel
      {...props}
      onSelectTab={vi.fn()}
      tabs={[...props.tabs]}
    />,
  );
  const input = screen.getByRole('textbox', {
    name: 'Rename Shell 1',
  }) as HTMLInputElement;
  // Starting the edit selects the name, so typing replaces it.
  expect(document.activeElement).toBe(input);
  expect([input.selectionStart, input.selectionEnd]).toEqual([0, 7]);
  await user.keyboard('Build');
  expect(input.value).toBe('Build');
  view.rerender(
    <CodingTerminalPanel
      {...props}
      onSelectTab={vi.fn()}
      tabs={[...props.tabs]}
    />,
  );
  expect(screen.getByRole('textbox', { name: 'Rename Shell 1' })).toBe(input);
  await user.keyboard(' logs');
  expect(input.value).toBe('Build logs');
  expect(props.onFinishRename).not.toHaveBeenCalled();
});
