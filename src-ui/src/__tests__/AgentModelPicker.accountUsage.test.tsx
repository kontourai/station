// @vitest-environment jsdom

/**
 * Opening the in-chat model popover over several engines starts no account
 * read per row (lane O, O-SQ1 item 5). The popover shows no "% left" today,
 * so no account-usage entry, cached or not, can appear in it either.
 */

import { cleanup, render, screen } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { AgentModelPicker } from '../components/agent-model/AgentModelPicker';
import { KeyboardShortcutsProvider } from '../contexts/KeyboardShortcutsContext';
import type { AgentModelEntry } from '../hooks/useAgentModelCatalog';
import { deviceSettingsStore } from '../lib/device-settings-store';
import { modelChoiceKey } from '../settings/modelPickerSelection';
import type { SelectableModel } from '../utils/modelCapabilities';

const engines = ['claude', 'codex', 'gemini', 'kiro', 'opencode'];
const model = (engine: string): SelectableModel => ({
  id: `${engine}-model`,
  name: `${engine} model`,
  providerId: engine,
});
const entries: AgentModelEntry[] = engines.map((engine, index) => ({
  slug: engine,
  name: `${engine} agent`,
  engineDefault: true,
  models: [
    model(engine),
    // A model on another engine: the popover's switches-agent group.
    {
      ...model(engines[(index + 1) % engines.length]!),
      executionAgentId: engines[(index + 1) % engines.length],
      engineName: engines[(index + 1) % engines.length],
    },
  ],
}));

let fetchSpy: ReturnType<typeof vi.fn>;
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
  fetchSpy = vi.fn(async () => new Response(null, { status: 404 }));
  vi.stubGlobal('fetch', fetchSpy);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function Harness() {
  const anchor = useRef<HTMLButtonElement>(null);
  return (
    <KeyboardShortcutsProvider>
      <button ref={anchor} type="button">
        Model
      </button>
      <AgentModelPicker
        entries={entries}
        agentSlug="codex"
        modelKey={modelChoiceKey(model('codex'))}
        anchorRef={anchor}
        onClose={vi.fn()}
        onSelect={vi.fn()}
        onRuntimeOptionChange={vi.fn()}
      />
    </KeyboardShortcutsProvider>
  );
}

test('opening the popover over five engines makes no account read and shows no % left', async () => {
  render(<Harness />);
  expect(await screen.findByText('codex model')).toBeTruthy();
  await new Promise((resolve) => setTimeout(resolve, 0));
  const accountReads = fetchSpy.mock.calls
    .map(([input]) => String(input))
    .filter((url) =>
      /account-usage|\/accounts\b|\/quota|credential-usage/.test(url),
    );
  expect(accountReads).toEqual([]);
  expect(screen.queryByText(/% left/)).toBeNull();
});
