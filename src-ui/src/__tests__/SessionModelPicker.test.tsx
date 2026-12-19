// @vitest-environment jsdom

import { authenticatedFetch } from '@kontourai/station-sdk';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { Profiler, useState } from 'react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { ResponsiveDialogSurface } from '../components/ResponsiveDialogSurface';
import { SessionModelPicker } from '../components/session/SessionModelPicker';
import { deviceSettingsStore } from '../lib/device-settings-store';
import type { SelectableModel } from '../utils/modelCapabilities';

// Each model row draws one default-size icon: the probe for which rows a
// render reaches. The current-model summary draws a larger one.
const renderLog = vi.hoisted(() => ({ events: [] as string[] }));
vi.mock('../components/icons/ModelIcon', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../components/icons/ModelIcon')>();
  return {
    ...actual,
    ModelIcon: (props: Parameters<typeof actual.ModelIcon>[0]) => {
      if (props.size === undefined)
        renderLog.events.push(`row:${props.model.id}`);
      return actual.ModelIcon(props);
    },
  };
});

vi.mock('@kontourai/station-sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-sdk')>()),
  authenticatedFetch: vi.fn(),
}));

beforeEach(() => {
  window.localStorage.clear();
  vi.mocked(authenticatedFetch).mockReset();
  deviceSettingsStore.reloadFromStorage();
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: vi.fn().mockReturnValue({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }),
  });
});

function renderPicker(overrides: Record<string, unknown> = {}) {
  const props = {
    models: [
      {
        id: 'gpt-5.6',
        name: 'GPT-5.6',
        capabilities: {
          supportsEffort: true,
          supportedEffortLevels: ['low', 'high', 'xhigh'],
        },
      },
      {
        id: 'gpt-5.5',
        name: 'GPT-5.5',
        capabilities: {
          supportsEffort: true,
          supportedEffortLevels: ['low', 'high', 'xhigh'],
        },
      },
    ],
    currentModel: 'gpt-5.6',
    defaultModel: 'gpt-5.5',
    runtimeOptions: { effort: 'high' },
    onSelect: vi.fn(),
    onReset: vi.fn(),
    onRuntimeOptionChange: vi.fn(),
    onClose: vi.fn(),
    ...overrides,
  };
  render(<SessionModelPicker {...props} />);
  return props;
}

function StandalonePickerHarness() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Choose a model
      </button>
      <button type="button">Outside picker</button>
      {open && (
        <SessionModelPicker
          models={[]}
          loading
          onSelect={vi.fn()}
          onReset={vi.fn()}
          onRuntimeOptionChange={vi.fn()}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

function renderNestedPicker(onOuterClose = vi.fn()) {
  function Harness() {
    const [pickerOpen, setPickerOpen] = useState(true);
    return (
      <ResponsiveDialogSurface
        layer="dialog"
        ariaLabel="New Chat"
        onClose={onOuterClose}
      >
        <button type="button">Outer dialog control</button>
        {pickerOpen && (
          <SessionModelPicker
            models={[
              {
                id: 'gpt-5.6',
                name: 'GPT-5.6',
                capabilities: {
                  supportsEffort: true,
                  supportedEffortLevels: ['low', 'high'],
                },
              },
            ]}
            currentModel="gpt-5.6"
            runtimeOptions={{ effort: 'high' }}
            onSelect={vi.fn()}
            onReset={vi.fn()}
            onRuntimeOptionChange={vi.fn()}
            onClose={() => setPickerOpen(false)}
          />
        )}
      </ResponsiveDialogSurface>
    );
  }

  render(<Harness />);
}

function modelChoices(group = screen.getByRole('group', { name: /^Models$/ })) {
  return Array.from(
    group.querySelectorAll<HTMLButtonElement>('button[aria-current]'),
  );
}

describe('SessionModelPicker', () => {
  test('a search key commits before any model row redraws', async () => {
    const models = [
      'gpt-5.6',
      'gpt-5.5',
      'gpt-5.4',
      'claude-opus',
      'claude-haiku',
    ].map((id) => ({ id, name: id.toUpperCase() }));
    render(
      <Profiler id="picker" onRender={() => renderLog.events.push('commit')}>
        <SessionModelPicker
          models={models}
          currentModel="gpt-5.6"
          onSelect={vi.fn()}
          onReset={vi.fn()}
          onRuntimeOptionChange={vi.fn()}
          onClose={vi.fn()}
        />
      </Profiler>,
    );
    const search = screen.getByRole('searchbox', { name: 'Search models' });
    for (const [value, rows] of [
      ['g', 3],
      ['gp', 3],
      ['gpt-5.5', 1],
      ['gp', 3],
      ['', 5],
    ] as const) {
      renderLog.events = [];
      fireEvent.change(search, { target: { value } });
      await act(async () => {});
      const firstCommit = renderLog.events.indexOf('commit');
      expect(
        renderLog.events.slice(0, firstCommit),
        `after "${value}"`,
      ).toEqual([]);
      expect(search).toHaveProperty('value', value);
      expect(modelChoices()).toHaveLength(rows);
    }
    // A key that leaves the same rows listed redraws none of them.
    renderLog.events = [];
    fireEvent.change(search, { target: { value: 'g' } });
    await act(async () => {});
    fireEvent.change(search, { target: { value: 'gpt' } });
    await act(async () => {});
    expect(renderLog.events.filter((event) => event !== 'commit')).toEqual([]);
  });

  test('keeps direct and engine routes distinct for the same model and provider', () => {
    renderPicker({
      currentModel: 'shared',
      currentProviderId: 'openai',
      models: [
        {
          id: 'shared',
          name: 'Direct model',
          providerId: 'openai',
          capabilities: {
            supportsEffort: true,
            supportedEffortLevels: ['high'],
          },
        },
        {
          id: 'shared',
          name: 'Codex model',
          providerId: 'openai',
          executionAgentId: 'codex',
          capabilities: {
            supportsEffort: true,
            supportedEffortLevels: ['low'],
          },
        },
      ] satisfies SelectableModel[],
    });
    expect(
      screen
        .getByRole('button', { name: /^Direct model/ })
        .getAttribute('aria-current'),
    ).toBe('true');
    expect(
      screen
        .getByRole('button', { name: /^Codex model/ })
        .getAttribute('aria-current'),
    ).toBe('false');
    expect(screen.getByRole('radio', { name: 'High' })).toBeTruthy();
    expect(screen.queryByRole('radio', { name: 'Low' })).toBeNull();
  });

  test('does not guess runtime settings when the current provider route is unknown', () => {
    renderPicker({
      currentModel: 'shared',
      models: [
        {
          id: 'shared',
          name: 'Shared model',
          providerId: 'first',
          capabilities: {
            supportsEffort: true,
            supportedEffortLevels: ['low'],
          },
        },
        {
          id: 'shared',
          name: 'Shared model',
          providerId: 'second',
          capabilities: {
            supportsEffort: true,
            supportedEffortLevels: ['high'],
          },
        },
      ],
    });
    expect(screen.queryByRole('group', { name: 'Thinking effort' })).toBeNull();
    expect(modelChoices()).toHaveLength(2);
  });

  test('shows settings only for the exact current provider route', () => {
    renderPicker({
      currentModel: 'shared',
      currentProviderId: 'second',
      models: [
        {
          id: 'shared',
          name: 'Shared model',
          providerId: 'first',
          capabilities: {
            supportsEffort: true,
            supportedEffortLevels: ['low'],
          },
        },
        {
          id: 'shared',
          name: 'Shared model',
          providerId: 'second',
          capabilities: {
            supportsEffort: true,
            supportedEffortLevels: ['high'],
          },
        },
      ],
    });
    expect(screen.getByRole('radio', { name: 'High' })).toBeTruthy();
    expect(screen.queryByRole('radio', { name: 'Low' })).toBeNull();
  });

  test('recovers from an empty collection and search without losing keyboard access', () => {
    renderPicker();
    fireEvent.click(screen.getByRole('button', { name: 'Favorites' }));
    expect(screen.getByText('No favorite models yet.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Browse all models' }));
    const search = screen.getByRole('searchbox', { name: 'Search models' });
    expect(document.activeElement).toBe(search);
    fireEvent.change(search, { target: { value: 'no such model' } });
    expect(screen.getByText('Nothing matches your search.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Browse all models' }));
    fireEvent.keyDown(search, { key: 'ArrowDown' });
    const firstModel = screen.getByRole('button', { name: /^GPT-5.6/ });
    expect(document.activeElement).toBe(firstModel);
    fireEvent.keyDown(firstModel, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(search);
  });

  test('uses reported effort labels and disables settings for an unavailable route', () => {
    renderPicker({
      models: [
        {
          id: 'gpt-5.6',
          name: 'GPT-5.6',
          available: false,
          capabilities: {
            supportsEffort: true,
            supportedEffortLevels: ['low', 'xhigh'],
            effortLabels: { xhigh: 'Extra High' },
          },
        },
      ],
    });
    expect(
      screen.getByRole('group', { name: 'Thinking effort' }),
    ).toHaveProperty('disabled', true);
    expect(screen.getByRole('radio', { name: 'Extra High' })).toBeTruthy();
    expect(screen.queryByRole('radio', { name: 'Medium' })).toBeNull();
  });

  test('distinguishes an unreachable cached catalog from a live empty catalog', () => {
    const { rerender } = render(
      <SessionModelPicker
        models={[]}
        stale
        onSelect={vi.fn()}
        onReset={vi.fn()}
        onRuntimeOptionChange={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(
      screen.getByText('Models unavailable while this Station is unreachable'),
    ).toBeTruthy();

    // A live empty catalog explains itself without fake choices: no effort
    // select even though a stored effort override is still present.
    rerender(
      <SessionModelPicker
        models={[]}
        stale={false}
        runtimeOptions={{ effort: 'high' }}
        onSelect={vi.fn()}
        onReset={vi.fn()}
        onRuntimeOptionChange={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(
      screen.getByText('This engine reported no selectable models'),
    ).toBeTruthy();
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.queryByText('Model not reported')).toBeNull();
  });

  test('selects a model and provider-supported effort directly', () => {
    const props = renderPicker();

    expect(screen.getByRole('group', { name: 'Thinking effort' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^GPT-5.5/ }));
    fireEvent.click(screen.getByRole('radio', { name: 'Highest' }));

    expect(props.onSelect).toHaveBeenCalledWith({
      id: 'gpt-5.5',
      name: 'GPT-5.5',
      capabilities: {
        supportsEffort: true,
        supportedEffortLevels: ['low', 'high', 'xhigh'],
      },
    });
    expect(props.onRuntimeOptionChange).toHaveBeenCalledWith('effort', 'xhigh');
    fireEvent.click(screen.getByRole('button', { name: 'Recent' }));
    expect(modelChoices()).toHaveLength(1);
    expect(screen.getByRole('button', { name: /^GPT-5.5/ })).toBeTruthy();
  });

  test('removes the effort override when model default is selected', () => {
    const props = renderPicker();
    fireEvent.click(screen.getByRole('radio', { name: 'Model default' }));
    expect(props.onRuntimeOptionChange).toHaveBeenCalledWith(
      'effort',
      undefined,
    );
  });

  test('does not invent effort controls when a model did not report them', () => {
    renderPicker({
      models: [{ id: 'provider-default', name: 'Provider default' }],
      currentModel: 'provider-default',
    });

    expect(screen.queryByRole('group', { name: 'Thinking effort' })).toBeNull();
  });

  test('shows long effort guidance below its short choice label', () => {
    renderPicker({
      models: [
        {
          id: 'model',
          name: 'Model',
          capabilities: {
            supportsEffort: true,
            supportedEffortLevels: ['high'],
            effortLabels: {
              high: 'Spend more time reasoning through complex tasks before producing a response.',
            },
          },
        },
      ],
      currentModel: 'model',
    });
    expect(screen.getByRole('radio', { name: 'High' })).toBeTruthy();
    expect(
      screen.getByText(
        'Spend more time reasoning through complex tasks before producing a response.',
      ),
    ).toBeTruthy();
  });

  test('shows the legacy reasoning-effort alias as the active choice', () => {
    renderPicker({ runtimeOptions: { reasoningEffort: 'high' } });
    expect(
      (screen.getByRole('radio', { name: 'High' }) as HTMLInputElement).checked,
    ).toBe(true);
  });

  test('inherits the reported default when legacy Fast is off', () => {
    renderPicker({
      models: [
        {
          id: 'model',
          name: 'Model',
          capabilities: {
            serviceTiers: [
              { id: 'standard', name: 'Standard' },
              {
                id: 'ultrafast',
                name: 'Ultrafast',
                description: 'Lower latency, higher cost.',
              },
            ],
            defaultServiceTier: 'ultrafast',
          },
        },
      ],
      currentModel: 'model',
      runtimeOptions: { fastMode: false },
    });
    expect(
      (screen.getByRole('radio', { name: 'Model default' }) as HTMLInputElement)
        .checked,
    ).toBe(true);
    expect(
      screen.getByText('Model default: Ultrafast. Lower latency, higher cost.'),
    ).toBeTruthy();
  });

  test('offers reported speed tiers independently of thinking effort and the legacy Fast toggle', () => {
    const props = renderPicker({
      models: [
        {
          id: 'model',
          name: 'Model',
          capabilities: {
            supportsEffort: true,
            supportedEffortLevels: ['low', 'high'],
            supportsFastMode: true,
            serviceTiers: [
              { id: 'default', name: 'Standard' },
              { id: 'priority', name: 'Fast' },
              {
                id: 'ultrafast',
                name: 'Ultrafast',
                description: 'Higher cost, lower latency.',
              },
              { id: 'flex', name: 'Economy' },
            ],
          },
        },
      ],
      currentModel: 'model',
      runtimeOptions: { effort: 'high', fastMode: true },
    });
    const speed = within(screen.getByRole('group', { name: 'Speed' }));
    expect(
      (speed.getByRole('radio', { name: 'Fast' }) as HTMLInputElement).checked,
    ).toBe(true);
    expect(
      (screen.getByRole('radio', { name: 'High' }) as HTMLInputElement).checked,
    ).toBe(true);
    expect(screen.queryByRole('checkbox', { name: /Fast/ })).toBeNull();
    fireEvent.click(speed.getByRole('radio', { name: 'Ultrafast' }));
    expect(props.onRuntimeOptionChange).toHaveBeenLastCalledWith(
      'serviceTier',
      'ultrafast',
    );
    fireEvent.click(speed.getByRole('radio', { name: 'Economy' }));
    expect(props.onRuntimeOptionChange).toHaveBeenLastCalledWith(
      'serviceTier',
      'flex',
    );
    fireEvent.click(speed.getByRole('radio', { name: 'Standard' }));
    expect(props.onRuntimeOptionChange).toHaveBeenLastCalledWith(
      'serviceTier',
      'default',
    );
    fireEvent.click(speed.getByRole('radio', { name: 'Model default' }));
    expect(props.onRuntimeOptionChange).toHaveBeenLastCalledWith(
      'serviceTier',
      null,
    );
  });

  test('gives mobile model browsing and settings separate views while preserving search', () => {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: vi.fn().mockReturnValue({
        matches: true,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }),
    });
    const props = renderPicker();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search models' }), {
      target: { value: '5.5' },
    });
    expect(screen.queryByRole('group', { name: 'Thinking effort' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    expect(screen.queryByRole('searchbox')).toBeNull();
    expect(screen.getByRole('group', { name: 'Thinking effort' })).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: 'Highest' }));
    expect(props.onRuntimeOptionChange).toHaveBeenCalledWith('effort', 'xhigh');
    expect(props.onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Models' }));
    expect(
      (
        screen.getByRole('searchbox', {
          name: 'Search models',
        }) as HTMLInputElement
      ).value,
    ).toBe('5.5');
    expect(modelChoices()).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(props.onClose).toHaveBeenCalledOnce();
  });

  test('renders one provider-reported Auto mode control', () => {
    const props = renderPicker({
      models: [
        {
          id: 'claude-opus',
          name: 'Claude Opus',
          capabilities: { supportsAutoMode: true },
        },
      ],
      currentModel: 'claude-opus',
      runtimeOptions: {},
    });

    const autoMode = screen.getByRole('checkbox', { name: 'Auto mode' });
    expect(screen.getAllByRole('checkbox', { name: 'Auto mode' })).toHaveLength(
      1,
    );
    expect((autoMode as HTMLInputElement).checked).toBe(true);
    fireEvent.click(autoMode);
    expect(props.onRuntimeOptionChange).toHaveBeenCalledWith('autoMode', false);
  });

  test('offers an explicit session reset', () => {
    const props = renderPicker({ defaultSourceLabel: 'agent default' });
    fireEvent.click(screen.getByRole('button', { name: 'Use agent default' }));
    expect(props.onReset).toHaveBeenCalledOnce();
  });

  test('a refused reset is disabled and states why', () => {
    const props = renderPicker({
      currentExecutionAgentId: 'codex-proxy',
      resetDisabledReason: 'Wait for the current turn to finish.',
    });
    const reset = screen.getByRole('button', {
      name: 'Use Agent defaults · Wait for the current turn to finish.',
    }) as HTMLButtonElement;
    expect(reset.disabled).toBe(true);
    fireEvent.click(reset);
    expect(props.onReset).not.toHaveBeenCalled();
  });

  test('an outside press closes the standalone picker', () => {
    render(<StandalonePickerHarness />);
    fireEvent.click(screen.getByRole('button', { name: 'Choose a model' }));
    expect(screen.getByRole('dialog', { name: 'Agent & model' })).toBeTruthy();

    fireEvent.pointerDown(
      screen.getByRole('button', { name: 'Outside picker' }),
    );

    expect(screen.queryByRole('dialog', { name: 'Agent & model' })).toBeNull();
  });

  test('owns Escape when nested in a parent dialog', () => {
    const onOuterClose = vi.fn();
    renderNestedPicker(onOuterClose);

    fireEvent.keyDown(
      screen.getByRole('searchbox', { name: 'Search models' }),
      {
        key: 'Escape',
      },
    );

    expect(screen.queryByRole('dialog', { name: 'Agent & model' })).toBeNull();
    expect(screen.getByRole('dialog', { name: 'New Chat' })).toBeTruthy();
    expect(onOuterClose).not.toHaveBeenCalled();
  });

  test('keeps the nested dialog lifecycle while its catalog is loading', () => {
    const onOuterClose = vi.fn();
    function Harness() {
      const [open, setOpen] = useState(true);
      return (
        <ResponsiveDialogSurface
          layer="dialog"
          ariaLabel="New Chat"
          onClose={onOuterClose}
        >
          {open && (
            <SessionModelPicker
              models={[]}
              loading
              onSelect={vi.fn()}
              onReset={vi.fn()}
              onRuntimeOptionChange={vi.fn()}
              onClose={() => setOpen(false)}
            />
          )}
        </ResponsiveDialogSurface>
      );
    }
    render(<Harness />);

    const picker = screen.getByRole('dialog', {
      name: 'Agent & model',
    });
    expect(screen.getByLabelText('Loading models')).toBeTruthy();
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: 'Close model picker' }),
    );
    fireEvent.keyDown(picker, { key: 'Escape' });

    expect(screen.queryByRole('dialog', { name: 'Agent & model' })).toBeNull();
    expect(screen.getByRole('dialog', { name: 'New Chat' })).toBeTruthy();
    expect(onOuterClose).not.toHaveBeenCalled();
  });

  test('restores focus after the nested picker closes', async () => {
    function Harness() {
      const [open, setOpen] = useState(false);
      return (
        <ResponsiveDialogSurface
          layer="dialog"
          ariaLabel="New Chat"
          onClose={vi.fn()}
        >
          <button type="button" onClick={() => setOpen(true)}>
            Configure model
          </button>
          {open && (
            <SessionModelPicker
              models={[{ id: 'gpt-5.6', name: 'GPT-5.6' }]}
              onSelect={vi.fn()}
              onReset={vi.fn()}
              onRuntimeOptionChange={vi.fn()}
              onClose={() => setOpen(false)}
            />
          )}
        </ResponsiveDialogSurface>
      );
    }
    render(<Harness />);
    const trigger = screen.getByRole('button', { name: 'Configure model' });
    trigger.focus();
    fireEvent.click(trigger);

    fireEvent.keyDown(
      screen.getByRole('searchbox', { name: 'Search models' }),
      {
        key: 'Escape',
      },
    );

    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  test('keeps phone focus inside the picker without opening the keyboard', () => {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: vi.fn().mockReturnValue({
        matches: true,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }),
    });
    renderNestedPicker();

    const picker = screen.getByRole('dialog', {
      name: 'Agent & model',
    });
    const close = screen.getByRole('button', { name: 'Done' });
    const search = screen.getByPlaceholderText('Search all models…');
    const focusable = Array.from(
      picker.querySelectorAll<HTMLElement>(
        'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [href], [tabindex]:not([tabindex="-1"])',
      ),
    );
    const last = focusable.at(-1)!;
    expect(document.activeElement).toBe(close);
    expect(document.activeElement).not.toBe(search);

    fireEvent.keyDown(close, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(last);
    fireEvent.keyDown(last, { key: 'Tab' });
    expect(document.activeElement).toBe(close);
  });

  test('discloses the exact route-qualified ID for the selected model', () => {
    const id = 'zai-coding-plan/glm-5.3-flash';
    renderPicker({
      models: [{ id, name: 'GLM-5.3-Flash', providerName: 'Z.ai' }],
      currentModel: id,
    });
    expect(
      screen.getByRole('button', { name: /^GLM-5\.3-Flash.*Z\.ai/ }),
    ).toBeTruthy();
    const modelId = screen.getByText('Model ID', { selector: 'summary' });
    fireEvent.click(modelId);
    expect(screen.getByText(id, { selector: 'code' }).textContent).toBe(id);
  });

  test('switches providers and keeps duplicate model names unambiguous', () => {
    const props = renderPicker({
      currentProviderId: 'codex-work',
      providers: [
        { id: 'codex-work', name: 'Codex · Work', available: true },
        { id: 'bedrock-prod', name: 'Bedrock · Prod', available: true },
        {
          id: 'litellm-local',
          name: 'LiteLLM · Local',
          available: false,
          detail: 'Setup required',
        },
      ],
      models: [
        {
          id: 'gpt-5.6',
          name: 'GPT-5.6',
          providerId: 'codex-work',
          providerName: 'Codex · Work',
          providerType: 'codex',
        },
        {
          id: 'gpt-5.6',
          name: 'GPT-5.6',
          providerId: 'bedrock-prod',
          providerName: 'Bedrock · Prod',
          providerType: 'bedrock',
        },
      ],
    });

    expect(
      screen.getByRole('button', { name: 'LiteLLM · Local Setup required' }),
    ).toHaveProperty('disabled', true);
    fireEvent.click(screen.getByRole('button', { name: 'Bedrock · Prod' }));
    const bedrockModel = screen.getByRole('button', {
      name: /^GPT-5.6Bedrock · Prod/,
    });
    expect(
      screen.queryByRole('button', { name: /^GPT-5.6Codex · Work/ }),
    ).toBeNull();
    fireEvent.click(bedrockModel);
    expect(props.onSelect).toHaveBeenCalledWith(
      expect.objectContaining({
        providerId: 'bedrock-prod',
        providerType: 'bedrock',
      }),
    );
  });

  test('composes capability filters and only treats the canonical tool-calls surface as tool calling', () => {
    renderPicker({
      models: [
        {
          id: 'reasoner',
          name: 'Reasoner',
          capabilities: { supportsEffort: true, contextWindow: 200_000 },
          supportsVision: true,
          toolSurface: ['tool-calls'],
        },
        { id: 'no-surface', name: 'No surface', toolSurface: null },
        { id: 'empty-surface', name: 'Empty surface', toolSurface: [] },
        { id: 'abort-only', name: 'Abort only', toolSurface: ['abort'] },
        { id: 'plain', name: 'Plain' },
      ],
    });
    expect(screen.getByText(/200k/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Vision' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Plain/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Vision' }));
    expect(screen.getByRole('button', { name: /^Reasoner/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Plain/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Tool calling' }));
    expect(screen.getByRole('button', { name: /^Reasoner/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^No surface/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Empty surface/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Abort only/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(modelChoices()).toHaveLength(5);
    expect(
      screen
        .getByRole('button', { name: 'Vision' })
        .getAttribute('aria-pressed'),
    ).toBe('false');
    expect(document.activeElement).toBe(
      screen.getByRole('searchbox', { name: 'Search models' }),
    );
  });

  test('clears capability filters without leaving Favorites', () => {
    renderPicker({
      models: [
        { id: 'vision', name: 'Vision model', supportsVision: true },
        { id: 'text', name: 'Text model' },
        { id: 'other', name: 'Other model' },
      ],
    });
    fireEvent.click(
      screen.getByRole('button', { name: 'Add Vision model to favorites' }),
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Add Text model to favorites' }),
    );
    const favorites = screen.getByRole('button', { name: 'Favorites' });
    fireEvent.click(favorites);
    fireEvent.click(screen.getByRole('button', { name: 'Vision' }));
    expect(modelChoices()).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(modelChoices()).toHaveLength(2);
    expect(favorites.getAttribute('aria-pressed')).toBe('true');
    expect(screen.queryByRole('button', { name: /^Other model/ })).toBeNull();
  });

  test.each([undefined, 'codex'])(
    'offers Current engine only for an active engine route (%s)',
    (currentExecutionAgentId) => {
      renderPicker({
        currentExecutionAgentId,
        models: [
          { id: 'direct', name: 'Direct model', providerId: 'openai' },
          {
            id: 'engine',
            name: 'Engine model',
            providerId: 'codex',
            executionAgentId: 'codex',
            engineName: 'Codex',
          },
        ],
      });
      const collection = screen.queryByRole('button', {
        name: 'Current engine',
      });
      if (!currentExecutionAgentId) {
        expect(collection).toBeNull();
        expect(modelChoices()).toHaveLength(2);
      } else {
        fireEvent.click(screen.getByRole('button', { name: 'Current engine' }));
        expect(modelChoices()).toHaveLength(1);
        expect(
          screen.getByRole('button', { name: /^Engine model/ }),
        ).toBeTruthy();
      }
    },
  );

  // The picker used to fetch Bedrock's pricing endpoint and render the result
  // beside the selected model whatever its provider, so an OpenAI or Ollama
  // route could display an Amazon price. Nothing sources a per-route price yet,
  // so the picker must show none rather than borrow one.
  test('renders no price and requests no pricing for a selected Bedrock model', async () => {
    renderPicker({
      models: [
        { id: 'bedrock-model', name: 'Bedrock model', providerType: 'bedrock' },
      ],
      currentModel: 'bedrock-model',
    });

    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: /^Bedrock model/ }),
      ).toBeTruthy(),
    );
    expect(authenticatedFetch).not.toHaveBeenCalled();
    expect(screen.queryByText(/\/M/)).toBeNull();
    expect(screen.queryByText(/Cost:/)).toBeNull();
  });

  test('searches across providers and persists a device-local favorite', () => {
    renderPicker({
      currentProviderId: 'codex-work',
      providers: [
        { id: 'codex-work', name: 'Codex · Work', available: true },
        { id: 'bedrock-prod', name: 'Bedrock · Prod', available: true },
      ],
      models: [
        {
          id: 'gpt-5.6',
          name: 'GPT-5.6',
          providerId: 'codex-work',
          providerName: 'Codex · Work',
        },
        {
          id: 'claude-sonnet',
          name: 'Claude Sonnet',
          providerId: 'bedrock-prod',
          providerName: 'Bedrock · Prod',
        },
      ],
    });

    fireEvent.change(screen.getByRole('searchbox', { name: 'Search models' }), {
      target: { value: 'bedrock' },
    });
    expect(screen.getByRole('button', { name: /^Claude Sonnet/ })).toBeTruthy();
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Add Claude Sonnet (Bedrock · Prod) to favorites',
      }),
    );
    expect(
      screen.getByRole('button', {
        name: 'Remove Claude Sonnet (Bedrock · Prod) from favorites',
      }),
    ).toBeTruthy();
    // archive#settings-revamp (archive#1359 convergence): model-picker
    // preferences now live in the registry-driven envelope's
    // `modelPickerPreferences` entry, not the retired
    // `station.device-settings` root.
    expect(
      deviceSettingsStore.get('modelPickerPreferences').favorites,
    ).toContain('bedrock-prod\u001fclaude-sonnet');
  });

  // #1208 review: nothing exercised the render seam. Removing the grouping
  // from the picker left every helper test green.
  test('renders routes the reviewed identity unites as one named group', () => {
    const sonnet = {
      canonicalId: 'anthropic:claude-sonnet-4-5',
      verifiedAgainst: 'reviewed 2026-08-31',
    };
    renderPicker({
      currentModel: undefined,
      models: [
        { id: 'gpt-5.6', name: 'GPT-5.6' },
        {
          id: 'claude-sonnet-4-5',
          name: 'Claude Sonnet 4.5',
          providerName: 'Anthropic',
          canonicalModelIdentity: sonnet,
        },
        {
          id: 'sonnet',
          name: 'sonnet',
          providerName: 'Claude Code',
          canonicalModelIdentity: sonnet,
        },
      ],
    });
    const group = screen.getByRole('group', { name: 'Claude Sonnet 4.5' });
    expect(group.tagName).toBe('FIELDSET');
    expect(modelChoices(group).map((option) => option.textContent)).toEqual([
      expect.stringContaining('Claude Sonnet 4.5'),
      expect.stringContaining('sonnet'),
    ]);
    expect(
      within(group).queryByRole('button', { name: /^GPT-5.6/ }),
    ).toBeNull();
    expect(screen.getByRole('group', { name: 'Models' })).toBeTruthy();
  });

  test('a lone identified route is a plain row, not a group of one', () => {
    renderPicker({
      currentModel: undefined,
      models: [
        {
          id: 'sonnet',
          name: 'sonnet',
          canonicalModelIdentity: {
            canonicalId: 'anthropic:claude-sonnet-4-5',
            verifiedAgainst: 'reviewed 2026-08-31',
          },
        },
      ],
    });
    expect(
      within(screen.getByRole('group', { name: 'Models' })).queryByRole(
        'group',
      ),
    ).toBeNull();
    expect(screen.getByRole('button', { name: /^sonnet/ })).toBeTruthy();
  });

  test('arrow keys cross a group boundary in visual order', () => {
    const sonnet = {
      canonicalId: 'anthropic:claude-sonnet-4-5',
      verifiedAgainst: 'reviewed 2026-08-31',
    };
    renderPicker({
      currentModel: undefined,
      models: [
        { id: 'gpt-5.6', name: 'GPT-5.6' },
        {
          id: 'claude-sonnet-4-5',
          name: 'Claude Sonnet 4.5',
          canonicalModelIdentity: sonnet,
        },
        { id: 'sonnet', name: 'sonnet', canonicalModelIdentity: sonnet },
        { id: 'gpt-5.5', name: 'GPT-5.5' },
      ],
    });
    const results = screen.getByRole('group', { name: /^Models$/ });
    const options = modelChoices(results);
    expect(options.map((option) => option.textContent)).toEqual([
      expect.stringContaining('GPT-5.6'),
      expect.stringContaining('Claude Sonnet 4.5'),
      expect.stringContaining('sonnet'),
      expect.stringContaining('GPT-5.5'),
    ]);
    // The boundary must actually exist: the middle two sit inside the group,
    // the outer two do not. Without this the test passes on a flat list.
    expect(
      options.map((option) => option.closest('fieldset') !== results),
    ).toEqual([false, true, true, false]);
    options[0]!.focus();
    fireEvent.keyDown(options[0]!, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(options[1]);
    fireEvent.keyDown(options[1]!, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(options[2]);
    fireEvent.keyDown(options[2]!, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(options[3]);
    fireEvent.keyDown(options[3]!, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(options[2]);
  });

  test('moves between model options with arrow, Home, and End keys', () => {
    renderPicker({ currentModel: undefined });
    const first = screen.getByRole('button', { name: /^GPT-5.6/ });
    const last = screen.getByRole('button', { name: /^GPT-5.5/ });

    first.focus();
    fireEvent.keyDown(first, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(last);
    fireEvent.keyDown(last, { key: 'Home' });
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(first, { key: 'End' });
    expect(document.activeElement).toBe(last);
  });

  test('shows effort choices and themes every checkbox with the shared controls', () => {
    renderPicker({
      models: [
        {
          id: 'claude-opus',
          name: 'Claude Opus',
          capabilities: {
            supportsEffort: true,
            supportedEffortLevels: ['low', 'high'],
            supportsAdaptiveThinking: true,
            supportsFastMode: true,
            supportsAutoMode: true,
          },
        },
      ],
      currentModel: 'claude-opus',
      runtimeOptions: { effort: 'high' },
    });

    const effort = screen.getByRole('group', { name: 'Thinking effort' });
    expect(within(effort).getByRole('radio', { name: 'High' })).toHaveProperty(
      'checked',
      true,
    );

    for (const name of ['Adaptive thinking', 'Fast mode', 'Auto mode']) {
      const checkbox = screen.getByRole('checkbox', { name });
      expect(checkbox.className).toContain('cb__input');
      // The themed control's visible box sibling — proves this rendered
      // through the shared `Checkbox` component, not a bare `<input>`.
      expect(checkbox.nextElementSibling?.className).toContain('cb__box');
      expect((checkbox as HTMLInputElement).type).toBe('checkbox');
    }
  });

  test.each([false, true])(
    'sets Claude Fast mode with agent scope %s even when a catalog alias reports it',
    (agentEngineScoped) => {
      const props = renderPicker({
        agentEngineScoped,
        models: [
          {
            id: 'claude-opus-5-5',
            name: 'Opus 5.5',
          },
          {
            id: 'default',
            name: 'Default (recommended)',
            resolvedModel: 'claude-opus-5-5',
            capabilities: { supportsFastMode: true },
          },
          {
            id: 'opus',
            name: 'Opus 5.5',
            resolvedModel: 'claude-opus-5-5',
            capabilities: { supportsFastMode: true },
          },
        ],
        currentModel: 'claude-opus-5-5',
        runtimeOptions: { fastMode: false },
      });
      fireEvent.click(screen.getByRole('checkbox', { name: 'Fast mode' }));
      expect(props.onRuntimeOptionChange).toHaveBeenCalledWith(
        'fastMode',
        true,
      );
    },
  );

  // archive#1806: the selected-model check glyph renders through its own
  // class (the CSS spans and centers it; jsdom cannot show that), and only on
  // the selected option, so it is a truthful selection indicator.
  test('renders the selected-model check glyph on the selected option only', () => {
    renderPicker();

    const options = modelChoices();
    const withCheck = options.filter((option) =>
      option.querySelector('.session-model-picker__model-check'),
    );
    expect(options.length).toBeGreaterThan(1);
    expect(withCheck).toEqual([
      screen.getByRole('button', { name: /^GPT-5.6/ }),
    ]);
  });
});
