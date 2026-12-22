/** @vitest-environment jsdom */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { InstalledAppActions } from '../InstalledAppActions';

const state = vi.hoisted(() => ({
  navigate: vi.fn(),
  draft: vi.fn(),
  reconciling: false,
}));
vi.mock('../../../contexts/NavigationContext', () => ({
  useNavigation: () => ({ navigate: state.navigate }),
}));
vi.mock('../../../lib/newChatIntent', () => ({
  openNewChatDraft: state.draft,
}));
vi.mock('@kontourai/station-sdk', () => ({
  useSkillExperienceInventoryQuery: () => ({
    data: {
      experiences: ['other', 'sample', 'sample'].map((pluginId) => ({
        identity: { pluginId },
      })),
    },
  }),
  useAgentsQuery: () => ({
    catalogState: state.reconciling ? 'reconciling' : undefined,
    data: [
      { plugin: 'other', slug: 'helper', name: 'Other', available: false },
      {
        plugin: 'sample',
        slug: 'helper',
        name: 'Helper',
        available: false,
        unavailableReason: 'Missing model',
        unavailableFix: { kind: 'model-connection' },
      },
    ],
  }),
}));
const plugin = {
  name: 'sample',
  displayName: 'Sample',
  version: '1',
  hasBundle: true,
};
test('opens the existing personal app by its actual slug and offers only a current agent repair', () => {
  const view = () => (
    <InstalledAppActions
      plugin={{ ...plugin, agents: [{ slug: 'helper' }] }}
      apps={[
        {
          id: 'a',
          name: 'Mine',
          slug: 'sample-2',
          plugin: 'sample',
          type: 'layout',
        },
      ]}
    />
  );
  const { rerender } = render(view());
  fireEvent.click(screen.getByRole('button', { name: 'Open Mine' }));
  expect(state.navigate).toHaveBeenCalledWith('/boards/sample-2');
  expect(screen.queryByText('Other')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Connect a model' }));
  expect(state.navigate).toHaveBeenCalledWith('/connections/models');
  state.reconciling = true;
  rerender(view());
  expect(screen.queryByText('Connect a model')).toBeNull();
});
test('only counts the selected plugin’s skills and requests a chooser without sending', async () => {
  state.draft.mockResolvedValue(false);
  render(
    <InstalledAppActions
      plugin={{ ...plugin, app: { kind: 'none' } }}
      apps={[]}
    />,
  );
  expect(screen.getByText(/2 visual skills/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Choose a skill' }));
  await waitFor(() =>
    expect(screen.getByRole('status').textContent).toContain('new chat'),
  );
  expect(state.draft).toHaveBeenCalledWith(
    { handoff: { kind: 'skills' } },
    expect.any(Function),
  );
});
