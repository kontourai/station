// @vitest-environment jsdom

import { engineConnectionId } from '@kontourai/station-contracts/agent-identity';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { useRef, useState } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { AgentModelPicker } from '../components/agent-model/AgentModelPicker';
import {
  agentModelSections,
  orderAgentModelEntries,
} from '../components/agent-model/agentModelSections';
import { resolveModelBrandKey } from '../components/icons/ModelIcon';
import { KeyboardShortcutsProvider } from '../contexts/KeyboardShortcutsContext';
import type { AgentModelEntry } from '../hooks/useAgentModelCatalog';
import { useKeyboardShortcut } from '../hooks/useKeyboardShortcut';
import { deviceSettingsStore } from '../lib/device-settings-store';
import { updateModelPickerPreferences } from '../settings/modelPickerPreferences';
import { modelChoiceKey } from '../settings/modelPickerSelection';
import type { SelectableModel } from '../utils/modelCapabilities';

const main: SelectableModel = {
  id: 'main',
  name: 'Main model',
  providerId: 'local',
  capabilities: {
    supportsEffort: true,
    supportedEffortLevels: ['low', 'high'],
    supportsFastMode: true,
    supportsAdaptiveThinking: true,
    supportsAutoMode: true,
    contextWindow: 100_000,
  },
};
const alternate: SelectableModel = {
  id: 'alternate',
  name: 'Alternate model',
  providerId: 'local',
  catalogRoute: { providerId: 'cliproxy', modelId: 'alternate' },
};
const remote: SelectableModel = {
  id: 'main',
  name: 'Remote model',
  providerId: 'local',
  environmentId: 'other',
};
const entries: AgentModelEntry[] = [
  { slug: 'station', name: 'Station Assistant', models: [remote] },
  {
    slug: 'codex',
    name: 'Codex',
    engineDefault: true,
    models: [main, alternate],
  },
  {
    slug: 'kiro',
    name: 'Kiro',
    engineDefault: true,
    models: [],
    available: false,
    unavailableReason: 'Install Kiro first.',
  },
];

beforeEach(() => {
  localStorage.clear();
  deviceSettingsStore.reloadFromStorage();
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function mount(
  overrides: Partial<React.ComponentProps<typeof AgentModelPicker>> = {},
) {
  const onSelect = vi.fn();
  const onRuntimeOptionChange = vi.fn();
  const onSwitchChat = vi.fn();
  function DockShortcut() {
    useKeyboardShortcut(
      'dock.session1',
      '1',
      ['cmd'],
      'First chat',
      onSwitchChat,
    );
    return null;
  }
  function Harness() {
    const anchor = useRef<HTMLButtonElement>(null);
    const [open, setOpen] = useState(true);
    return (
      <KeyboardShortcutsProvider>
        <DockShortcut />
        <button ref={anchor} type="button" onClick={() => setOpen(true)}>
          Open picker
        </button>
        {open && (
          <AgentModelPicker
            entries={entries}
            agentSlug="codex"
            modelKey={modelChoiceKey(main)}
            anchorRef={anchor}
            onClose={() => setOpen(false)}
            onSelect={onSelect}
            approvals={<button type="button">Approvals</button>}
            onRuntimeOptionChange={onRuntimeOptionChange}
            {...overrides}
          />
        )}
      </KeyboardShortcutsProvider>
    );
  }
  render(<Harness />);
  return { onSelect, onRuntimeOptionChange, onSwitchChat };
}

test('puts coding agents ahead of Station Assistant and keeps override routes in a separate section', () => {
  expect(
    orderAgentModelEntries(entries, 'kiro').map((entry) => entry.slug),
  ).toEqual(['kiro', 'codex', 'station']);
  const agent = entries[0]!;
  const switched = {
    ...main,
    executionAgentId: 'claude',
    engineName: 'Claude Code',
  };
  expect(
    agentModelSections({ ...agent, models: [main, alternate, switched] }).map(
      (section) => section.label,
    ),
  ).toEqual(['local', 'cliproxy', 'Claude Code']);
  expect(modelChoiceKey(main)).not.toEqual(modelChoiceKey(remote));
});

test('a provider section reads as its connection name, not its id', () => {
  const codex = entries[1]!;
  expect(
    agentModelSections({
      ...codex,
      models: codex.models.map((model) =>
        (model.catalogRoute?.providerId ?? model.providerId) === 'cliproxy'
          ? { ...model, providerName: 'CLIProxy · Team' }
          : model,
      ),
    }).map((section) => section.label),
  ).toEqual(['local', 'CLIProxy · Team']);
});

test('tab order follows rail, search, models, options and footer', () => {
  const { onRuntimeOptionChange } = mount();
  const dialog = screen.getByRole('dialog', { name: 'Agent & model' });
  const rail = within(dialog).getByRole('navigation', { name: 'Agents' });
  const search = within(dialog).getByRole('searchbox');
  const model = within(dialog).getByRole('button', { name: 'Main model' });
  const effort = within(dialog).getByRole('radio', { name: 'High' });
  const fast = within(dialog).getByRole('checkbox', { name: 'Fast mode' });
  const approvals = within(dialog).getByRole('button', { name: 'Approvals' });
  const inOrder = [rail, search, model, effort, fast, approvals];
  for (let i = 1; i < inOrder.length; i++) {
    expect(
      inOrder[i - 1]?.compareDocumentPosition(inOrder[i]!) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  }
  fireEvent.click(effort);
  expect(onRuntimeOptionChange).toHaveBeenCalledWith('effort', 'high');
  fireEvent.click(fast);
  expect(onRuntimeOptionChange).toHaveBeenCalledWith('fastMode', true);
  expect(within(dialog).getByText(/100k/)).toBeTruthy();
  expect(
    within(dialog).getByRole('checkbox', { name: 'Adaptive thinking' }),
  ).toBeTruthy();
  expect(
    within(dialog).getByRole('checkbox', { name: 'Auto mode' }),
  ).toBeTruthy();
});

test('a model row without a brand mark shows a glyph, not initials outside its name', () => {
  mount();
  const row = screen.getByRole('button', { name: 'Alternate model' });
  // Visible text stays inside the accessible name (WCAG 2.5.3): no "AM".
  expect(row.textContent?.trim()).toBe('Alternate model');
  expect(row.querySelector('.brand-icon svg')).toBeTruthy();
});

test('same-route pointer selection stays open and Enter requests close', () => {
  const { onSelect } = mount();
  const alternateRow = screen.getByRole('button', {
    name: 'Alternate model',
  });
  fireEvent.click(alternateRow);
  expect(onSelect).toHaveBeenLastCalledWith(
    { agentSlug: 'codex', model: alternate },
    { keepOpen: true },
  );
  fireEvent.keyDown(alternateRow, { key: 'Enter' });
  expect(onSelect).toHaveBeenLastCalledWith(
    { agentSlug: 'codex', model: alternate },
    { keepOpen: false },
  );
});

test('favorites and recent can browse across agents and expose hidden rows on demand', () => {
  updateModelPickerPreferences((current) => ({
    ...current,
    favorites: [modelChoiceKey(remote)],
    recents: [modelChoiceKey(main)],
    hidden: [modelChoiceKey(alternate)],
  }));
  mount({ agentSlug: 'station' });
  fireEvent.click(screen.getByRole('button', { name: /Favorites/ }));
  expect(
    screen.getByRole('button', { name: /Remote model Station Assistant/ }),
  ).toBeTruthy();
  expect(screen.getByRole('button', { name: /Main model Codex/ })).toBeTruthy();
  fireEvent.change(screen.getByRole('searchbox'), {
    target: { value: 'Alternate' },
  });
  expect(screen.queryByRole('button', { name: 'Alternate model' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Show 1 hidden' }));
  expect(
    screen.getByRole('button', { name: /Alternate model Codex/ }),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Kiro' }));
  expect(screen.getAllByText('Install Kiro first.').length).toBeGreaterThan(0);
});

test('a coding app keeps favorites, recent models and keyboard search on that app', () => {
  updateModelPickerPreferences((current) => ({
    ...current,
    favorites: [modelChoiceKey(remote), modelChoiceKey(main)],
    recents: [modelChoiceKey(remote), modelChoiceKey(alternate)],
  }));
  const { onSelect } = mount({ agentSlug: 'station' });
  fireEvent.click(screen.getByRole('button', { name: 'Codex' }));
  fireEvent.click(screen.getByRole('button', { name: 'Favorites' }));
  expect(screen.getByRole('button', { name: /Main model Codex/ })).toBeTruthy();
  expect(
    screen.getByRole('button', { name: /Alternate model Codex/ }),
  ).toBeTruthy();
  expect(screen.queryByText('Remote model')).toBeNull();
  const search = screen.getByRole('searchbox');
  fireEvent.change(search, { target: { value: 'Remote' } });
  expect(screen.getByText('No model called “Remote” in Codex.')).toBeTruthy();
  fireEvent.keyDown(search, {
    key: '1',
    metaKey: /MAC/i.test(navigator.platform),
    ctrlKey: !/MAC/i.test(navigator.platform),
  });
  expect(onSelect).not.toHaveBeenCalled();
});

test('an engine that only needs enabling is described plainly in the picker', () => {
  mount({
    entries: [
      {
        slug: 'codex',
        name: 'codex',
        engineDisplayName: 'Codex',
        engineDefault: true,
        models: [],
        available: false,
        unavailableReason: "Agent 'codex' has no authored Agent definition.",
        unavailableFix: { kind: 'engine-disabled' },
        enable: { engineConnectionId: engineConnectionId('codex') },
      },
    ],
  });
  expect(
    screen.getAllByText(
      "Codex isn't turned on for chats yet. Enable it to start chatting.",
    ).length,
  ).toBeGreaterThan(0);
  expect(screen.queryByText(/authored Agent definition/)).toBeNull();
});

test('approval entry gives focus to the footer control', () => {
  mount({ initialFocus: 'approvals' });
  expect(document.activeElement).toBe(
    screen.getByRole('button', { name: 'Approvals' }),
  );
});

test('renders autopilot slot inside the model options region alongside runtime options', () => {
  mount({
    autopilot: <button type="button">Autopilot off</button>,
  });
  const options = screen.getByRole('complementary', { name: 'Model options' });
  expect(
    within(options).getByRole('button', { name: 'Autopilot off' }),
  ).toBeTruthy();
  expect(within(options).getByRole('group', { name: 'Effort' })).toBeTruthy();
});

test('resolves bundled provider and model brand marks across direct and proxy routes', () => {
  expect(
    resolveModelBrandKey({
      id: 'claude-opus-4-5',
      name: 'Claude Opus 4.5',
      providerId: 'cliproxy',
    }),
  ).toBe('claude');
  expect(
    resolveModelBrandKey({
      id: 'gpt-5-4',
      name: 'GPT-5.4 Codex',
      providerId: 'codex',
    }),
  ).toBe('codex');
  expect(
    resolveModelBrandKey({
      id: 'gemini-2.5-pro',
      name: 'Gemini 2.5 Pro',
      providerId: 'google',
    }),
  ).toBe('gemini');
  expect(
    resolveModelBrandKey({
      id: 'grok-4',
      name: 'Grok 4',
      providerId: 'xai',
    }),
  ).toBe('grok-build');
  expect(
    resolveModelBrandKey({
      id: 'custom-model',
      name: 'Custom',
      providerId: 'anthropic',
    }),
  ).toBe('claude');
});

test('the model number shortcut owns the key only while the picker is open', () => {
  const { onSelect, onSwitchChat } = mount();
  const press = () =>
    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: '1',
      metaKey: /MAC/i.test(navigator.platform),
      ctrlKey: !/MAC/i.test(navigator.platform),
    });
  press();
  expect(onSelect).toHaveBeenCalledWith(
    { agentSlug: 'codex', model: main },
    { keepOpen: false },
  );
  expect(onSwitchChat).not.toHaveBeenCalled();
  fireEvent.keyDown(screen.getByRole('dialog', { name: 'Agent & model' }), {
    key: 'Escape',
  });
  expect(screen.queryByRole('dialog', { name: 'Agent & model' })).toBeNull();
  press();
  expect(onSwitchChat).toHaveBeenCalledOnce();
});
