/** @vitest-environment jsdom */
import type {
  ToolAccessRequest,
  ToolLibrarySource,
} from '@kontourai/station-contracts/tool-library';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const station = vi.hoisted(() => ({
  source: undefined as unknown,
  change: vi.fn(),
  record: vi.fn(),
  navigate: vi.fn(),
}));
const request: ToolAccessRequest = {
  id: 'q',
  projectId: 'd',
  projectSlug: 'docs-site',
  projectName: 'Docs site',
  requesterId: 'u',
  requesterName: 'Maya',
  sourceId: 'linear',
  sourceKind: 'integration',
  sourceName: 'Linear',
  status: 'pending',
  createdAt: '2026-12-24T10:00:00.000Z',
  updatedAt: '2026-12-24T10:00:00.000Z',
};
const source = (extra: Partial<ToolLibrarySource> = {}): ToolLibrarySource => ({
  id: 'linear',
  kind: 'integration',
  name: 'Linear',
  from: 'MCP Registry',
  installed: true,
  enabled: true,
  permitted: true,
  operatorOnly: false,
  tools: [
    { name: 'list_issues', title: 'List issues', readOnly: true },
    { name: 'create_issue', title: 'Create issue', readOnly: false },
    { name: 'sync' },
    { name: 'hidden', disabled: true },
  ],
  ...extra,
});

vi.mock('@kontourai/station-sdk/tool-library', () => ({
  useOwnToolAccess: () => ({
    data: { principalId: 'owner', station: { operator: true } },
  }),
  useToolRequests: () => ({ data: [request] }),
  useToolLibrary: () => ({
    data: { sources: station.source ? [station.source] : [] },
  }),
  useToolLibraryChange: () => ({ mutateAsync: station.change }),
}));
vi.mock('../../../views/agent-editor/ToolLibraryContext', () => ({
  useToolLibraryClient: () => ({}),
}));
vi.mock('../../../hooks/useRecordInboxDecision', () => ({
  useRecordInboxDecision: () => (_key: string, words: string) => () =>
    station.record(words),
}));
vi.mock('../../../utils/attentionOpen', async (original) => ({
  ...(await original<object>()),
  navigateToAttentionTarget: station.navigate,
}));
vi.mock('../../../views/RegistryView', () => ({
  RegistryView: () => <p>The app and what it may do</p>,
}));

import { ToolRequestsPanel } from '../ToolRequestsPanel';

beforeEach(() => {
  vi.clearAllMocks();
  station.change.mockResolvedValue({ status: 'available' });
});
afterEach(cleanup);

const actions = () =>
  [...screen.queryAllByRole('button'), ...screen.queryAllByRole('link')].map(
    (control) => control.textContent,
  );

test('a tool that is not here yet leads to its page, and nothing is changed from the card', () => {
  station.source = source({ installed: false, enabled: false, tools: [] });
  const leave = vi.fn();
  render(<ToolRequestsPanel requestId="q" onLeave={leave} />);
  expect(
    screen.getByText(
      'Not on this Station yet. You see what it runs before it is added.',
    ),
  ).toBeTruthy();
  expect(actions()).toEqual(['Details', 'Decline', 'Review and add…']);
  const link = screen.getByRole('link', { name: 'Review and add…' });
  expect(link.getAttribute('href')).toBe(
    '/customize/tools/new?from=list&add=linear',
  );
  fireEvent.click(link);
  expect(station.navigate).toHaveBeenCalledExactlyOnceWith(
    '/customize/tools/new?from=list&add=linear',
  );
  expect(leave).toHaveBeenCalledOnce();
  expect(station.change).not.toHaveBeenCalled();
});

test('an app that is not here yet opens its permissions first', async () => {
  station.source = source({ kind: 'plugin', installed: false, enabled: false });
  const kind = request.sourceKind;
  request.sourceKind = 'plugin';
  try {
    render(<ToolRequestsPanel requestId="q" />);
    fireEvent.click(screen.getByRole('button', { name: 'Review and add…' }));
    expect(await screen.findByText('The app and what it may do')).toBeTruthy();
    expect(station.change).not.toHaveBeenCalled();
  } finally {
    request.sourceKind = kind;
  }
});

test.each([
  ['turned off', { enabled: false }, /turned off or not set up/],
  ['not open to the Project', { permitted: false }, /not open to Docs site/],
])('a tool that is %s leads to its settings', (_, extra, words) => {
  station.source = source(extra);
  render(<ToolRequestsPanel requestId="q" />);
  expect(screen.getByText(words)).toBeTruthy();
  expect(
    screen
      .getByRole('link', { name: 'Open its settings' })
      .getAttribute('href'),
  ).toBe('/customize/tools/linear');
  expect(screen.queryByRole('button', { name: /^Let / })).toBeNull();
});

test('a tool that is here says who may use it, and lets the person who asked add it', async () => {
  station.source = source();
  render(<ToolRequestsPanel requestId="q" />);
  expect(
    screen.getByText(
      'On this Station already. Every Project may use it, unless its owner limits tools.',
    ),
  ).toBeTruthy();
  // Declining would not take it away from anyone; turning it off does.
  expect(actions()).toEqual(['Details', 'Let them add it', 'Turn it off…']);
  const off = screen.getByRole('link', { name: 'Turn it off… in Tools' });
  expect(off.getAttribute('href')).toBe('/customize/tools/linear');
  fireEvent.click(off);
  expect(station.navigate).toHaveBeenCalledExactlyOnceWith(
    '/customize/tools/linear',
  );
  expect(station.change).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Let them add it' }));
  await waitFor(() =>
    expect(station.record).toHaveBeenCalledExactlyOnceWith(
      'Maya can add it now.',
    ),
  );
  expect(station.change).toHaveBeenCalledExactlyOnceWith({
    path: '/requests/q/complete',
    body: { expectedActor: 'owner' },
  });
});

test('Details say where it comes from, what it can do, whose account and for how long', () => {
  station.source = source({ personalAccount: true });
  render(<ToolRequestsPanel requestId="q" />);
  fireEvent.click(screen.getByRole('button', { name: 'Details' }));
  const facts = document.querySelector('.tool-requests-panel__facts')!;
  expect(facts.textContent).toContain('FromMCP Registry');
  expect(facts.textContent).toContain(
    '1 only read, 1 can change things, 1 without a word on that',
  );
  expect(facts.textContent).toContain('List issuesCreate issuesync');
  expect(facts.textContent).not.toContain('hidden');
  expect(facts.textContent).toContain('Each person signs in with their own');
  expect(facts.textContent).toContain('Until you turn it off');
});

test('a tool its catalog no longer lists can only be declined', async () => {
  station.source = undefined;
  render(<ToolRequestsPanel requestId="q" />);
  expect(screen.getByText('Its catalog no longer lists it.')).toBeTruthy();
  expect(actions()).toEqual(['Details', 'Decline']);
  fireEvent.click(screen.getByRole('button', { name: 'Decline' }));
  await waitFor(() =>
    expect(station.record).toHaveBeenCalledExactlyOnceWith('Declined.'),
  );
});
