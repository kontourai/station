/** @vitest-environment jsdom */
/**
 * #5995: the install preview shows the engine each contributed Agent that
 * names none will run on, preselected with the server's offer, changeable
 * before confirming, and sent with the install only to a host that applies it.
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import { InstallPreviewModal } from '../InstallPreviewModal';

const capability = vi.hoisted(() => ({
  supported: true as boolean | null,
  registry: false as boolean | null,
}));

vi.mock('@kontourai/station-sdk', () => ({
  usePluginAgentEnginesCapability: () => ({ data: capability.supported }),
  usePluginRegistryAgentEnginesCapability: () => ({
    data: capability.registry,
  }),
  useEngineConnectionsQuery: () => ({
    data: [
      {
        id: 'claude',
        name: 'Claude Code',
        kind: 'agent',
        type: 'claude',
        enabled: true,
        capabilities: ['agent-runtime'],
        config: { engineId: 'claude' },
      },
      {
        id: 'codex',
        name: 'Codex',
        kind: 'agent',
        type: 'codex',
        enabled: true,
        capabilities: ['agent-runtime'],
        config: { engineId: 'codex' },
      },
    ],
  }),
}));

beforeEach(() => {
  capability.supported = true;
  capability.registry = false;
});

function renderPreview(
  confirm = vi.fn(),
  skips = new Set<string>(),
  defaultConnectionId: string | null = 'claude',
) {
  render(
    <InstallPreviewModal
      previewData={{
        valid: true,
        components: [
          {
            type: 'agent',
            id: 'drops',
            engine: { defaultConnectionId },
          },
          { type: 'agent', id: 'pinned' },
        ],
        conflicts: [],
      }}
      previewSkips={skips}
      installPending={false}
      onClose={vi.fn()}
      onToggleSkip={vi.fn()}
      onConfirm={confirm}
    />,
  );
  return confirm;
}

test('an Agent that names no engine shows the offered engine, and the pick is sent with the install', () => {
  const confirm = renderPreview();
  const engines = screen.getAllByRole('combobox', { name: 'Engine' });
  // Only the Agent the server offered a choice for gets a row.
  expect(engines).toHaveLength(1);
  expect((engines[0] as HTMLSelectElement).value).toBe('claude');
  fireEvent.click(screen.getByRole('button', { name: 'Confirm Install' }));
  expect(confirm).toHaveBeenLastCalledWith('preserve', { drops: 'claude' });

  fireEvent.change(engines[0], { target: { value: 'codex' } });
  fireEvent.click(screen.getByRole('button', { name: 'Confirm Install' }));
  expect(confirm).toHaveBeenLastCalledWith('preserve', { drops: 'codex' });

  fireEvent.change(engines[0], { target: { value: '' } });
  fireEvent.click(screen.getByRole('button', { name: 'Confirm Install' }));
  expect(confirm).toHaveBeenLastCalledWith('preserve', { drops: null });
});

test('an Agent left on a Station default sends no choice', () => {
  const confirm = renderPreview(vi.fn(), new Set(), null);
  expect(
    (screen.getByRole('combobox', { name: 'Engine' }) as HTMLSelectElement)
      .value,
  ).toBe('');
  fireEvent.click(screen.getByRole('button', { name: 'Confirm Install' }));
  expect(confirm).toHaveBeenLastCalledWith('preserve', {});
});

test('a skipped Agent has no engine row and sends no choice', () => {
  const confirm = renderPreview(vi.fn(), new Set(['agent:drops']));
  expect(screen.queryByRole('combobox', { name: 'Engine' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Confirm Install' }));
  expect(confirm).toHaveBeenLastCalledWith('preserve', {});
});

test('a host without the capability shows no engine row and is sent nothing', () => {
  capability.supported = false;
  const confirm = renderPreview();
  expect(screen.queryByRole('combobox', { name: 'Engine' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Confirm Install' }));
  expect(confirm).toHaveBeenLastCalledWith('preserve');
});
