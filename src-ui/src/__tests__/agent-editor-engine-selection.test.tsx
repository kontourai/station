/** @vitest-environment jsdom */

import type { ConnectionConfig } from '@kontourai/station-contracts/tool';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import type { Dispatch, SetStateAction } from 'react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { navigationStore } from '../contexts/navigation-store';
import { AgentEditorEngineSelection } from '../views/agent-editor/AgentEditorEngineSelection';
import { formFromAgent } from '../views/agent-editor/agentsViewUtils';
import type { AgentFormData } from '../views/agent-editor/types';

const managed: ConnectionConfig = {
  id: 'bedrock-runtime',
  kind: 'agent',
  type: 'bedrock-runtime',
  name: 'Station Managed',
  enabled: true,
  status: 'ready',
  capabilities: ['agent-runtime'],
  config: { engineId: 'station' },
  prerequisites: [],
};

const ready: ConnectionConfig = {
  ...managed,
  id: 'codex',
  type: 'codex',
  name: 'Codex',
  config: { engineId: 'codex' },
};

const unready: ConnectionConfig = {
  ...ready,
  id: 'claude',
  type: 'claude',
  name: 'Claude Runtime',
  status: 'missing_prerequisites',
  config: { engineId: 'claude' },
};

function renderPicker(
  form = formFromAgent({ slug: 'writer', name: 'Writer' }),
  agentConnections = [managed, ready, unready],
) {
  const setForm = vi.fn<Dispatch<SetStateAction<AgentFormData>>>();
  const onEngineKindChange = vi.fn();
  render(
    <AgentEditorEngineSelection
      form={form}
      setForm={setForm}
      locked={false}
      agentConnections={agentConnections}
      engineKind={form.execution.agentConnectionId ? 'cli' : 'model'}
      onEngineKindChange={onEngineKindChange}
      stationConnectionId={managed.id}
    />,
  );
  return { setForm, onEngineKindChange };
}

function enginePicker() {
  return screen.getByRole<HTMLSelectElement>('combobox', { name: 'Engine' });
}

afterEach(() => {
  cleanup();
  navigationStore.navigate('/');
});

describe('Agent engine selection', () => {
  test('shows one Station choice and keeps setup-required engines visible and disabled', () => {
    renderPicker();

    const picker = enginePicker();
    const options = within(picker).getAllByRole<HTMLOptionElement>('option');
    expect(options.map(({ value }) => value)).toEqual([
      '',
      ready.id,
      unready.id,
    ]);
    expect(picker.value).toBe('');
    expect(
      within(picker).getByRole('option', { name: 'Station' }),
    ).toBeTruthy();
    expect(options[1]?.disabled).toBe(false);
    expect(options[2]?.disabled).toBe(true);
    expect(options[2]?.textContent).toContain('Setup required');
  });

  test('shows the Agent’s existing external binding', () => {
    renderPicker(
      formFromAgent({
        slug: 'writer',
        name: 'Writer',
        execution: { agentConnectionId: ready.id },
      }),
    );
    expect(enginePicker().value).toBe(ready.id);
  });

  test('retains a missing binding and links to Engines for setup', () => {
    navigationStore.navigate('/agents/writer');
    renderPicker(
      formFromAgent({
        slug: 'writer',
        name: 'Writer',
        execution: { agentConnectionId: 'missing-engine' },
      }),
      [managed],
    );

    const picker = enginePicker();
    expect(picker.value).toBe('missing-engine');
    expect(
      within(picker).getByRole('option', { name: 'Unavailable engine' }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Set up engine' }));
    expect(navigationStore.getSnapshot().pathname).toBe('/customize/engines');
  });

  test.each([
    [unready.id, ready.id, 'cli'],
    [ready.id, '', 'model'],
  ])(
    'switching from %s to %s preserves the Agent’s authored settings',
    (from, to, kind) => {
      const authored = formFromAgent({
        slug: 'writer',
        name: 'Writer',
        prompt: 'Write a summary.',
        skills: ['writing'],
        toolsConfig: { mcpServers: ['filesystem'] },
        execution: {
          agentConnectionId: from,
          modelConnectionId: 'previous-provider',
          runtimeOptions: { previous: true },
        },
      });
      const { setForm, onEngineKindChange } = renderPicker(authored);
      fireEvent.change(enginePicker(), { target: { value: to } });

      expect(onEngineKindChange).toHaveBeenCalledExactlyOnceWith(kind);
      expect(setForm).toHaveBeenCalledTimes(1);
      const update = setForm.mock.calls[0]?.[0];
      if (typeof update !== 'function')
        throw new Error('Expected a form update');
      const next = update(authored);
      expect(next.execution).toMatchObject({
        agentConnectionId: to,
        modelConnectionId: '',
        runtimeOptions: {},
      });
      expect(next.prompt).toBe(authored.prompt);
      expect(next.skills).toEqual(authored.skills);
      expect(next.tools).toEqual(authored.tools);
    },
  );

  test.each([
    ['', 'Station'],
    [ready.id, ready.name],
  ])(
    'shows the built-in Agent’s runtime engine %s without offering a picker',
    (agentConnectionId, label) => {
      renderPicker(
        formFromAgent({
          slug: 'station',
          name: 'Station',
          execution: { agentConnectionId },
        }),
      );

      expect(screen.queryByRole('combobox')).toBeNull();
      expect(screen.getByRole('status', { name: 'Engine' }).textContent).toBe(
        label,
      );
      expect(
        screen.getByRole('button', { name: 'Change it in Settings' }),
      ).toBeTruthy();
    },
  );
});
