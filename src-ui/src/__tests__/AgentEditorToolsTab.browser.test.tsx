// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { expect, test, vi } from 'vitest';
import { NavigationProvider } from '../contexts/NavigationContext';
import { AgentEditorToolsTab } from '../views/agent-editor/AgentEditorToolsTab';
import {
  buildAgentPayload,
  createEmptyAgentForm,
} from '../views/agent-editor/agentsViewUtils';

vi.mock('@kontourai/station-sdk', () => ({
  useIntegrationsQuery: () => ({ data: [] }),
}));
vi.mock('@kontourai/station-sdk/tool-library', () => ({
  useToolLibrary: () => ({}),
  // A Station that cannot answer the Station tools read shows no such row;
  // `agent-station-tools.browser.test.ts` (with the server's read) covers the row itself.
  useAgentStationTools: () => ({
    data: null,
    isPending: false,
    isError: false,
    isFetching: false,
  }),
}));
vi.mock('../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: 'http://station.test' }),
  useHostRequestAuthorityScope: () => undefined,
}));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => null }));

function Harness({
  engineId = 'claude',
  locked = false,
}: {
  engineId?: string;
  locked?: boolean;
}) {
  const [form, setForm] = useState(() => ({
    ...createEmptyAgentForm(),
    slug: 'browser-fixture',
  }));
  return (
    <NavigationProvider>
      <AgentEditorToolsTab
        form={form}
        setForm={setForm}
        locked={locked}
        engineId={engineId}
      />
      <output aria-label="Saved tools">
        {JSON.stringify(buildAgentPayload(form).tools ?? {})}
      </output>
    </NavigationProvider>
  );
}

test('the Browser tools switch writes tools.browser', () => {
  render(<Harness />);
  const toggle = screen.getByRole('switch', { name: 'Browser tools' });
  expect(toggle.getAttribute('aria-checked')).toBe('true');
  fireEvent.click(toggle);
  expect(toggle.getAttribute('aria-checked')).toBe('false');
  expect(
    JSON.parse(screen.getByLabelText('Saved tools').textContent ?? ''),
  ).toMatchObject({ browser: false });
  fireEvent.click(toggle);
  expect(toggle.getAttribute('aria-checked')).toBe('true');
});

test('a locked agent cannot change browser tools', () => {
  render(<Harness locked />);
  expect(
    (screen.getByRole('switch', { name: 'Browser tools' }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
});

test.each(['station', 'codex'])(
  '%s omits the unavailable Browser tools switch',
  (engineId) => {
    render(<Harness engineId={engineId} />);
    expect(screen.queryByRole('switch', { name: 'Browser tools' })).toBeNull();
  },
);

test('saves the Station instructions switch as an explicit opt-out', () => {
  render(<Harness />);
  fireEvent.click(
    screen.getByRole('switch', { name: "Station's instructions" }),
  );
  expect(
    JSON.parse(screen.getByLabelText('Saved tools').textContent ?? ''),
  ).toMatchObject({ stationInstructions: false });
});
