/**
 * @vitest-environment jsdom
 */

import { render, screen } from '@testing-library/react';
import { describe, expect, test, vi } from 'vitest';
import { navigationStore } from '../contexts/navigation-store';

let runtimeConnectionsMock: Array<{ id: string; name: string }> = [];

vi.mock('@kontourai/station-sdk', () => ({
  useEngineConnectionsQuery: () => ({
    data: runtimeConnectionsMock,
  }),
}));

vi.mock('../components/ModelSelector', () => ({
  ModelSelector: ({
    value,
    placeholder,
  }: {
    value: string;
    placeholder?: string;
  }) => (
    <input
      aria-label="Default Model"
      defaultValue={value}
      placeholder={placeholder}
      readOnly
    />
  ),
}));

vi.mock('../utils/execution', () => ({
  preferredChatRuntime: (connections: Array<{ id: string; name: string }>) =>
    connections[0] ?? null,
  runtimeCatalogVisibleModels: (
    runtime: { id: string; name: string } | null,
  ) =>
    runtime
      ? [
          {
            id: 'runtime-model',
            name: 'Runtime Model',
            originalId: 'runtime-model',
          },
        ]
      : [],
}));

const navigateMock = vi.fn(
  (...args: Parameters<typeof navigationStore.navigate>) =>
    navigationStore.navigate(...args),
);
vi.mock('../contexts/NavigationContext', () => ({
  useNavigation: () => ({ navigate: navigateMock }),
}));

import { fireEvent } from '@testing-library/react';
import { useUnsavedGuard } from '../hooks/useUnsavedGuard';
import { AgentDefaultsSection } from '../views/settings/AgentDefaultsSection';

const baseProps = {
  validationErrors: {},
  validationWarnings: {},
  onChange: vi.fn(),
  region: 'us-east-1',
  regionError: undefined,
  onRegionChange: vi.fn(),
  // Pass-through by default (the "not dirty" case) — tests below that need
  // the intercepting behavior render `GuardedHarness` instead.
};

/** The parent registers its dirty state with the real navigation store. */
function GuardedHarness({ dirty }: { dirty: boolean }) {
  const { DiscardModal } = useUnsavedGuard(dirty);
  return (
    <>
      <AgentDefaultsSection
        {...baseProps}
        config={{ defaultModel: '' }}
        showRegion
      />
      <DiscardModal />
    </>
  );
}

describe('AgentDefaultsSection', () => {
  test('names both template-variable type controls and changes only the chosen row', () => {
    const onChange = vi.fn();
    render(
      <AgentDefaultsSection
        {...baseProps}
        config={{
          defaultModel: '',
          templateVariables: [
            { key: '', type: 'static', value: 'keep' },
            { key: 'launchDate', type: 'date' },
          ],
        }}
        onChange={onChange}
        showRegion={false}
      />,
    );
    const first = screen.getByRole('combobox', {
      name: 'Template variable 1 type',
    });
    const second = screen.getByRole('combobox', {
      name: 'Template variable 2 type',
    });
    expect((first as HTMLSelectElement).value).toBe('static');
    expect((second as HTMLSelectElement).value).toBe('date');
    fireEvent.change(second, { target: { value: 'time' } });
    expect(onChange).toHaveBeenCalledExactlyOnceWith({
      defaultModel: '',
      templateVariables: [
        { key: '', type: 'static', value: 'keep' },
        { key: 'launchDate', type: 'time' },
      ],
    });
  });

  test('says which agents get the extra instructions and lets the person clear them', () => {
    const onChange = vi.fn();
    render(
      <AgentDefaultsSection
        {...baseProps}
        config={{ defaultModel: '', systemPrompt: 'Use plain words.' }}
        onChange={onChange}
        showRegion={false}
      />,
    );
    const input = screen.getByRole('textbox', {
      name: "Instructions for Station's own agents",
      description:
        "Added for agents that run on Station's own engine. Claude Code, Codex and other engines use their own.",
    });
    fireEvent.change(input, { target: { value: '' } });
    expect(onChange).toHaveBeenCalledWith({
      defaultModel: '',
      systemPrompt: '',
    });
    expect(
      screen.getByText(/external engines receive the authored placeholders/),
    ).toBeTruthy();
  });

  test('uses generic default-model hint when no runtime-backed options are available', () => {
    runtimeConnectionsMock = [];

    render(
      <AgentDefaultsSection
        {...baseProps}
        config={{ defaultModel: '' }}
        showRegion
      />,
    );

    expect(
      screen.getByText(
        "Default model for new chats and agents that don't specify one.",
      ),
    ).toBeTruthy();
  });

  test('mentions the preferred runtime when runtime-backed model options are available', () => {
    runtimeConnectionsMock = [{ id: 'codex', name: 'Codex Runtime' }];

    render(
      <AgentDefaultsSection
        {...baseProps}
        config={{ defaultModel: '' }}
        showRegion
      />,
    );

    expect(
      screen.getByText(
        "Default model for new chats and agents that don't specify one. Options currently come from Codex Runtime.",
      ),
    ).toBeTruthy();
  });

  test('hides the region field when disabled', () => {
    render(
      <AgentDefaultsSection
        {...baseProps}
        config={{ defaultModel: '' }}
        showRegion={false}
      />,
    );

    expect(screen.queryByLabelText('Default Region')).toBeNull();
  });

  test('shows the region field when enabled', () => {
    render(
      <AgentDefaultsSection
        {...baseProps}
        config={{ defaultModel: '' }}
        showRegion
      />,
    );

    expect(screen.getByLabelText('Default Region')).toBeTruthy();
  });

  test('does not label the instructions field as a global override', () => {
    render(
      <AgentDefaultsSection
        {...baseProps}
        config={{ defaultModel: '' }}
        showRegion
      />,
    );

    expect(
      screen.getByText("Instructions for Station's own agents"),
    ).toBeTruthy();
    expect(screen.queryByText('Global System Instructions')).toBeNull();
  });

  // archive#settings-revamp 1.
  describe('unsaved-guard wiring for the "Open Agents" cross-links', () => {
    test('both Default model and Default region captions navigate to /agents when the page is not dirty', () => {
      navigationStore.navigate('/guard-origin');
      navigateMock.mockClear();
      render(<GuardedHarness dirty={false} />);

      const links = screen.getAllByRole('button', { name: 'Open Agents' });
      expect(links).toHaveLength(2);

      fireEvent.click(links[0]);
      expect(navigateMock).toHaveBeenCalledWith('/agents');
      expect(window.location.pathname).toBe('/agents');
      expect(screen.queryByText('Unsaved Changes')).toBeNull();

      navigationStore.navigate('/guard-origin');
      navigateMock.mockClear();
      fireEvent.click(links[1]);
      expect(navigateMock).toHaveBeenCalledWith('/agents');
      expect(window.location.pathname).toBe('/agents');
      expect(screen.queryByText('Unsaved Changes')).toBeNull();
    });

    // The interception is what this section wires; the resume is not. That the
    // Discard button settles the deferred navigation to its target is
    // `useUnsavedGuard`'s own contract, driven end to end in
    // `src-ui/src/__tests__/useUnsavedGuard.test.tsx` -- 'Discard on an
    // intercepted route change completes that navigation', which drives a plain
    // `navigationStore.navigate` like this link's and clicks a real Discard.
    // The route this link carries is pinned by the clean-page case above.
    test('default-model caption: a dirty page intercepts navigation with the discard-confirmation modal instead of silently navigating away', () => {
      navigationStore.navigate('/guard-origin');
      navigateMock.mockClear();
      render(<GuardedHarness dirty />);

      const links = screen.getAllByRole('button', { name: 'Open Agents' });
      fireEvent.click(links[0]);

      expect(window.location.pathname).toBe('/guard-origin');
      expect(screen.getByText('Unsaved Changes')).toBeTruthy();
      expect(
        screen.getByText('You have unsaved changes. Discard them?'),
      ).toBeTruthy();
    });

    test('region caption: a dirty page intercepts navigation with the discard-confirmation modal instead of silently navigating away', () => {
      navigationStore.navigate('/guard-origin');
      navigateMock.mockClear();
      render(<GuardedHarness dirty />);

      const links = screen.getAllByRole('button', { name: 'Open Agents' });
      fireEvent.click(links[1]);

      expect(window.location.pathname).toBe('/guard-origin');
      expect(screen.getByText('Unsaved Changes')).toBeTruthy();
    });
  });
});

describe('AgentDefaultsSection under a managed policy (#4517)', () => {
  const managed = (locked: boolean) => ({
    source: 'managed' as const,
    locked,
    organization: 'Acme',
    supportUrl: 'https://help.example/station',
  });

  function renderWith(provenance: Record<string, ReturnType<typeof managed>>) {
    runtimeConnectionsMock = [];
    return render(
      <AgentDefaultsSection
        {...baseProps}
        config={{
          defaultModel: 'managed-model',
          systemPrompt: 'Managed prompt.',
          templateVariables: [{ key: 'TEAM', type: 'static', value: 'a' }],
        }}
        provenance={provenance}
        showRegion
      />,
    );
  }

  test('each bespoke editor of a locked setting is disabled, badged and linked to help', () => {
    renderWith({
      defaultModel: managed(true),
      region: managed(true),
      systemPrompt: managed(true),
      templateVariables: managed(true),
    });
    for (const control of [
      screen.getByLabelText('Default Model'),
      document.getElementById('region'),
      document.getElementById('systemPrompt'),
      screen.getByDisplayValue('TEAM'),
      screen.getByText('+ Add Variable'),
    ])
      expect(control?.matches(':disabled')).toBe(true);
    expect(screen.getAllByText('Managed by Acme')).toHaveLength(4);
    for (const link of screen.getAllByRole('link', { name: 'Get help' }))
      expect(link.getAttribute('href')).toBe('https://help.example/station');
  });

  test('a provider lock disables the model too: they are one choice', () => {
    renderWith({ defaultLLMProvider: managed(true) });
    expect(screen.getByLabelText('Default Model').matches(':disabled')).toBe(
      true,
    );
    expect(document.getElementById('systemPrompt')?.matches(':disabled')).toBe(
      false,
    );
  });

  test('a managed default stays editable and says whose default it is', () => {
    renderWith({ systemPrompt: managed(false) });
    expect(screen.getByText('Acme default')).toBeTruthy();
    expect(document.getElementById('systemPrompt')?.matches(':disabled')).toBe(
      false,
    );
    expect(screen.queryByRole('link', { name: 'Get help' })).toBeNull();
  });
});
