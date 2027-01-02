// @vitest-environment jsdom

import { mcpToolApprovalKey } from '@kontourai/station-shared/mcp-tool-selection';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { useState } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import { NavigationProvider } from '../contexts/NavigationContext';
import { AgentEditorToolsTab } from '../views/agent-editor/AgentEditorToolsTab';
import {
  buildAgentPayload,
  createEmptyAgentForm,
} from '../views/agent-editor/agentsViewUtils';

const instanceId = 'fbc78c48-db21-4e98-a741-f36926372e75';
vi.mock('@kontourai/station-sdk', () => ({
  useIntegrationsQuery: () => ({
    data: [
      {
        id: 'docs',
        kind: 'mcp',
        enabled: true,
        displayName: 'Docs',
        probe: {
          ok: false,
          authorization: { state: 'token-expired-refresh-failed' },
        },
      },
    ],
  }),
}));
vi.mock('@kontourai/station-sdk/tool-library', () => ({
  // A Station that cannot answer the Station tools read shows no such row;
  // `agent-station-tools.browser.test.ts` (with the server's read) covers the row itself.
  useAgentStationTools: () => ({
    data: null,
    isPending: false,
    isError: false,
    isFetching: false,
  }),
  useToolLibrary: () => ({
    data: {
      canManageAgents: true,
      sources: [
        {
          id: 'docs',
          kind: 'integration',
          name: 'Docs',
          installed: true,
          enabled: true,
          permitted: true,
          instanceId,
          tools: [{ name: 'find', title: 'Find a document' }],
        },
        {
          id: 'station-control',
          kind: 'integration',
          name: 'Station Control',
          installed: true,
          enabled: true,
          permitted: true,
          instanceId,
          tools: [],
        },
      ],
    },
  }),
}));
vi.mock('../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: 'http://station.test' }),
  useHostRequestAuthorityScope: () => undefined,
}));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => null }));

function Harness() {
  const [form, setForm] = useState(() => {
    const initial = createEmptyAgentForm();
    initial.name = 'Researcher';
    initial.slug = 'researcher';
    initial.tools.mcpServers = ['docs'];
    initial.toolsOriginal = {
      mcpServers: ['docs'],
      mcpServerInstances: { docs: instanceId },
    };
    return initial;
  });
  const [saved, save] = useState<unknown>();
  return (
    <NavigationProvider>
      <AgentEditorToolsTab
        form={form}
        setForm={setForm}
        locked={false}
        engineId="claude"
        engineName="Claude Code"
      />
      <button type="button" onClick={() => save(buildAgentPayload(form).tools)}>
        Save draft
      </button>
      <output aria-label="Saved tools">{JSON.stringify(saved)}</output>
    </NavigationProvider>
  );
}

afterEach(cleanup);

test('each tool server is a card with its live status and a posture select; Choose tools opens per-tool exceptions', () => {
  render(<Harness />);
  expect(screen.getByRole('link', { name: 'Docs' }).getAttribute('href')).toBe(
    '/customize/tools/docs',
  );
  expect(screen.getByText('Needs sign-in')).toBeTruthy();
  expect(
    screen.getByRole('combobox', { name: 'Approval for Docs' }),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Choose tools' }));
  const dialog = screen.getByRole('dialog', { name: 'Choose tools' });
  expect(
    within(dialog).getByRole('combobox', {
      name: 'Approval for Find a document',
    }),
  ).toBeTruthy();
});

test("Claude Code's own tool servers: Keep them writes add, Use only these writes replace", () => {
  render(<Harness />);
  fireEvent.click(screen.getByRole('button', { name: 'Keep them' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
  expect(
    JSON.parse(screen.getByLabelText('Saved tools').textContent ?? '').mcpMode,
  ).toBe('add');
  fireEvent.click(screen.getByRole('button', { name: 'Use only these' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
  expect(
    JSON.parse(screen.getByLabelText('Saved tools').textContent ?? '').mcpMode,
  ).toBe('replace');
});

test('links to Customize › Tools to add and sign in to servers', () => {
  render(<Harness />);
  expect(
    screen
      .getByRole('link', {
        name: 'Add and sign in to servers in Customize › Tools',
      })
      .getAttribute('href'),
  ).toBe('/customize/tools');
});

test('cancelling foreground confirmation cannot save a wildcard, and confirming writes the canonical grant', () => {
  render(<Harness />);
  const posture = screen.getByRole('combobox', { name: 'Approval for Docs' });
  fireEvent.change(posture, { target: { value: 'always' } });
  fireEvent.click(
    within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
  expect(
    JSON.parse(screen.getByLabelText('Saved tools').textContent ?? '')
      .autoApprove,
  ).toBeUndefined();
  fireEvent.change(posture, { target: { value: 'always' } });
  fireEvent.click(
    within(screen.getByRole('dialog')).getByRole('button', {
      name: 'Run without asking',
    }),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
  expect(
    JSON.parse(screen.getByLabelText('Saved tools').textContent ?? '')
      .autoApprove,
  ).toEqual([mcpToolApprovalKey('docs')]);
});

test('the installed attachment picker excludes Station Control', () => {
  render(<Harness />);
  fireEvent.click(screen.getByRole('button', { name: 'Add tool server' }));
  expect(
    within(screen.getByRole('dialog')).queryByText('Station Control'),
  ).toBeNull();
});
