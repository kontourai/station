// @vitest-environment jsdom

import { agentId } from '@kontourai/station-contracts/agent-identity';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  ChatWorkspacePreviewContext,
  DEFAULT_CHAT_WORKSPACE_PREVIEW,
} from '../../../app-shell/chat-workspace-preview';
import { AuthorityPersistenceContext } from '../../../contexts/AuthorityPersistenceContext';
import { deviceSettingsStore } from '../../../lib/device-settings-store';
import type { NewChatModelChoice } from '../../../utils/modelCapabilities';
import { StartModelPicker } from '../StartMenus';

const preview = vi.hoisted(() => new Set<string>());
vi.mock('../../../hooks/useSurfaceVisibilityFlags', () => ({
  useSurfaceVisibilityFlags: () => preview,
}));
vi.mock('../../../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => undefined,
}));
vi.mock('../../../hooks/useDevicePresentation', () => ({
  useDevicePresentation: () => undefined,
}));
vi.mock('@kontourai/station-sdk', () => ({
  useSshEnvironmentsQuery: () => ({ data: [], isSuccess: true }),
  usePeerCredentialsQuery: () => ({ data: [], isSuccess: true }),
}));

beforeEach(() => {
  window.localStorage.clear();
  deviceSettingsStore.reloadFromStorage();
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: vi.fn().mockReturnValue({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }),
  });
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(cleanup);

const models = [
  {
    id: 'fast-model',
    name: 'Fast model',
    capabilities: { supportsEffort: true, supportedEffortLevels: ['low'] },
  },
  { id: 'deep-model', name: 'Deep model' },
];

/** The Home and dock start composers' chip menu: open until it closes. */
function Harness({
  choice,
  onSelect = vi.fn(),
  onReset = vi.fn(),
  onRuntimeOptionChange = vi.fn(),
}: {
  choice?: NewChatModelChoice;
  onSelect?: () => void;
  onReset?: () => void;
  onRuntimeOptionChange?: () => void;
}) {
  const [open, setOpen] = useState(true);
  if (!open) return <p>picker closed</p>;
  return (
    <StartModelPicker
      anchor={null}
      layer="dialog"
      models={models}
      loading={false}
      modelConnections={[]}
      choice={choice}
      defaultModel={{ id: 'deep-model', source: 'project default' }}
      onSelect={onSelect}
      onReset={onReset}
      onRuntimeOptionChange={onRuntimeOptionChange}
      onClose={() => setOpen(false)}
    />
  );
}

describe('StartModelPicker', () => {
  test('choosing a Model applies it and closes the picker', async () => {
    const onSelect = vi.fn();
    render(<Harness onSelect={onSelect} />);
    const choices = within(
      await screen.findByRole('region', { name: /^Models$/ }),
    );
    fireEvent.click(choices.getByRole('button', { name: /^Fast model/ }));
    expect(onSelect).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'fast-model' }),
    );
    await waitFor(() => expect(screen.getByText('picker closed')).toBeTruthy());
  });

  test('the reset names the default source, and resetting closes the picker', async () => {
    const onReset = vi.fn();
    const onRuntimeOptionChange = vi.fn();
    render(
      <Harness
        choice={{ modelId: 'fast-model', providerOptions: {} }}
        onReset={onReset}
        onRuntimeOptionChange={onRuntimeOptionChange}
      />,
    );
    // An effort change is not a finished choice: the picker stays.
    await screen.findByRole('group', { name: 'Effort' });
    fireEvent.click(await screen.findByRole('radio', { name: 'Low' }));
    expect(onRuntimeOptionChange).toHaveBeenCalledWith('effort', 'low');
    expect(screen.queryByText('picker closed')).toBeNull();

    expect(
      screen.queryByRole('button', { name: /session override/ }),
    ).toBeNull();
    fireEvent.click(
      screen.getByRole('button', { name: 'Use project default' }),
    );
    expect(onReset).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.getByText('picker closed')).toBeTruthy());
  });
});

test.each([false, true])(
  'the Station-scoped start picker keeps execution overrides with either preview setting (%s)',
  async (enabled) => {
    const onSelect = vi.fn();
    const external = {
      id: 'external',
      name: 'External model',
      engineName: 'Codex',
      executionAgentId: 'codex',
    };
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ChatWorkspacePreviewContext.Provider
          value={{ ...DEFAULT_CHAT_WORKSPACE_PREVIEW, enabled }}
        >
          <StartModelPicker
            anchor={null}
            layer="dialog"
            models={[...models, external]}
            loading={false}
            modelConnections={[]}
            profile={{ slug: agentId('reviewer'), name: 'Reviewer' }}
            onEnvironmentChange={vi.fn()}
            onSelect={onSelect}
            onReset={vi.fn()}
            onRuntimeOptionChange={vi.fn()}
            onClose={vi.fn()}
          />
        </ChatWorkspacePreviewContext.Provider>
      </QueryClientProvider>,
    );
    const picker = within(
      screen.getByRole('dialog', {
        name: 'Agent & model',
      }),
    );
    await picker.findByRole('searchbox');
    const override = within(picker.getByRole('region', { name: 'Codex' }));
    fireEvent.click(override.getByRole('button', { name: /^External model/ }));
    expect(onSelect).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ id: external.id, executionAgentId: 'codex' }),
    );
  },
);

test('the Station control remains inside the picker dismissal and focus boundary', async () => {
  const onClose = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <StartModelPicker
        anchor={null}
        layer="dialog"
        models={models}
        loading={false}
        modelConnections={[]}
        profile={{ slug: agentId('reviewer'), name: 'Reviewer' }}
        onEnvironmentChange={vi.fn()}
        onSelect={vi.fn()}
        onReset={vi.fn()}
        onRuntimeOptionChange={vi.fn()}
        onClose={onClose}
      />
    </QueryClientProvider>,
  );
  const station = await screen.findByRole('combobox', {
    name: 'Execution Station',
  });
  fireEvent.pointerDown(station);
  expect(onClose).not.toHaveBeenCalled();
  expect(
    screen.getByRole('dialog', { name: 'Agent & model' }).contains(station),
  ).toBe(true);
  // #4403: one dialog, named by its visible title, not a dialog in a dialog.
  expect(screen.getAllByRole('dialog')).toHaveLength(1);
});

test('the Station-scoped reset never reads a bare "Use" when the default source is unknown', async () => {
  const onReset = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <StartModelPicker
        anchor={null}
        layer="dialog"
        models={models}
        loading={false}
        modelConnections={[]}
        profile={{ slug: agentId('reviewer'), name: 'Reviewer' }}
        onEnvironmentChange={vi.fn()}
        choice={{ modelId: 'fast-model', providerOptions: {} }}
        defaultModel={{ id: 'deep-model', source: 'unknown' }}
        onSelect={vi.fn()}
        onReset={onReset}
        onRuntimeOptionChange={vi.fn()}
        onClose={vi.fn()}
      />
    </QueryClientProvider>,
  );
  fireEvent.click(
    await screen.findByRole('button', { name: 'Use Agent defaults' }),
  );
  expect(onReset).toHaveBeenCalledTimes(1);
});

test('the Station model picker keeps a chosen model open for effort and the footer action', async () => {
  const onSelect = vi.fn();
  const onClose = vi.fn();
  function StationModelChoice() {
    const [choice, setChoice] = useState<NewChatModelChoice>();
    return (
      <StartModelPicker
        anchor={null}
        layer="dialog"
        models={models}
        loading={false}
        modelConnections={[]}
        profile={{ slug: agentId('reviewer'), name: 'Reviewer' }}
        onEnvironmentChange={vi.fn()}
        choice={choice}
        onSelect={(model) => {
          onSelect(model);
          setChoice({ modelId: model.id, providerOptions: {} });
        }}
        onRuntimeOptionChange={(key, value) =>
          setChoice(
            (current) =>
              current && {
                ...current,
                providerOptions: { ...current.providerOptions, [key]: value },
              },
          )
        }
        keepOpenOnSelect={(model) => model.id === 'fast-model'}
        footer={choice && <button type="button">Apply model</button>}
        onClose={onClose}
      />
    );
  }
  render(
    <QueryClientProvider client={new QueryClient()}>
      <StationModelChoice />
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByRole('button', { name: /^Fast model$/ }));
  expect(onSelect).toHaveBeenCalledOnce();
  expect(onClose).not.toHaveBeenCalled();
  const effort = (await screen.findByRole('radio', {
    name: 'Low',
  })) as HTMLInputElement;
  fireEvent.click(effort);
  expect(effort.checked).toBe(true);
  expect(screen.getByRole('button', { name: 'Apply model' })).toBeTruthy();
});

test('work defaults stay with the verified identity and reject unavailable models', async () => {
  const apply = vi.fn();
  const picker = (namespace: string, available = true) => (
    <AuthorityPersistenceContext.Provider
      value={{ namespace, status: 'verified', observation: null }}
    >
      <StartModelPicker
        anchor={null}
        layer="dialog"
        models={[models[0], { ...models[1], available }]}
        loading={false}
        modelConnections={[]}
        defaultModel={{ id: 'deep-model' }}
        onSelect={vi.fn()}
        onClose={vi.fn()}
        workDefaults={{ binding: 'alpha', onApply: apply }}
      />
    </AuthorityPersistenceContext.Provider>
  );
  const panel = render(picker('a'));
  const label = 'Work defaults';
  expect(screen.queryByLabelText(label)).toBeNull();
  preview.add('project-coordination');
  try {
    panel.rerender(picker('a'));
    fireEvent.click(await screen.findByRole('button', { name: label }));
    fireEvent.click(await screen.findByText('Save for Review'));
    expect(
      await screen.findByText('Review default saved on this device.'),
    ).toBeTruthy();
    panel.rerender(picker('b'));
    expect(screen.queryByText(/Review default saved/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: label }));
    expect(await screen.findByText('Save for Review')).toBeTruthy();
    expect(screen.queryByText(/Review · /)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: label }));
    panel.rerender(picker('a', false));
    fireEvent.click(screen.getByRole('button', { name: label }));
    expect(
      (await screen.findByText('Review · Unavailable')).closest('button')
        ?.disabled,
    ).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: label }));
    expect(apply).not.toHaveBeenCalled();
    panel.rerender(picker('a'));
    fireEvent.click(await screen.findByRole('button', { name: label }));
    fireEvent.click(await screen.findByText('Review · Deep model'));
    expect(apply).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'deep-model' }),
      'Review',
    );
    fireEvent.click(await screen.findByRole('button', { name: label }));
    fireEvent.click(await screen.findByText('Forget Review'));
    fireEvent.click(screen.getByRole('button', { name: label }));
    expect(await screen.findByText('Save for Review')).toBeTruthy();
    expect(screen.queryByText(/Review · /)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: label }));
  } finally {
    preview.clear();
  }
});
