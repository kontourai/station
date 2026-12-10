/**
 * @vitest-environment jsdom
 */

/**
 * #5462 (`apps-04`): an installed app's detail says what it puts in the
 * sidebar, what it brings, what it uses from Station and where it can open,
 * and its layout can be added to my apps.
 *
 * The facts are the contract's own derivation from the real Enterprise
 * example (its plugin.json and layout.json), the same derivation the server
 * sends on `GET /api/plugins`; the SDK is the stubbed seam.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { deriveRegistryAppFacts } from '@kontourai/station-contracts/catalog';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const state = vi.hoisted(() => ({
  previews: [{ id: 'pane-apps', enabled: true }] as Array<{
    id: string;
    enabled: boolean;
  }>,
  capability: { isPending: false, data: true as boolean | null },
  addCalls: [] as unknown[],
  navigate: vi.fn(),
}));

vi.mock('@kontourai/station-sdk', async (importActual) => ({
  ...(await importActual<typeof import('@kontourai/station-sdk')>()),
  useFeaturePreviewsQuery: () => ({ data: state.previews }),
  usePluginLayoutAppsCapability: () => state.capability,
  usePluginPaneAppsCapability: () => state.capability,
  useAddPluginPaneAppMutation: () => ({ isPending: false, error: null }),
  useAddPluginLayoutAppMutation: () => ({
    isPending: false,
    error: null,
    mutate: (
      input: unknown,
      options?: { onSuccess?: (board: { slug: string }) => void },
    ) => {
      state.addCalls.push(input);
      options?.onSuccess?.({ slug: 'enterprise' });
    },
  }),
}));
vi.mock('../../../contexts/NavigationContext', () => {
  const navigation = () => ({ navigate: state.navigate });
  return {
    useNavigation: (selector?: (value: unknown) => unknown) =>
      selector ? selector(navigation()) : navigation(),
    useNavigationActions: navigation,
  };
});
vi.mock('../WorkspaceHomeRoleSection', () => ({
  WorkspaceHomeRoleSection: () => null,
}));

import { PluginDetailPanel } from '../PluginDetailPanel';
import type { ReadyPlugin } from '../types';

const EXAMPLE = join(__dirname, '../../../../../examples/enterprise-layout');
const manifest = JSON.parse(
  readFileSync(join(EXAMPLE, 'plugin.json'), 'utf8'),
) as Parameters<typeof deriveRegistryAppFacts>[0]['manifest'] & {
  capabilities: string[];
};
const layout = JSON.parse(readFileSync(join(EXAMPLE, 'layout.json'), 'utf8'));

function enterprise(overrides: Partial<ReadyPlugin> = {}): ReadyPlugin {
  return {
    name: 'enterprise-layout',
    displayName: 'Enterprise',
    version: '1.0.0',
    hasBundle: true,
    installationReadiness: { state: 'ready' } as never,
    layout: { slug: 'enterprise', name: 'Enterprise' },
    capabilities: manifest.capabilities,
    app: deriveRegistryAppFacts({ manifest, layouts: [layout] }),
    ...overrides,
  } as ReadyPlugin;
}

function detailProps(
  selected: ReadyPlugin,
): ComponentProps<typeof PluginDetailPanel> {
  return {
    selected,
    updates: [],
    message: null,
    settingsData: undefined,
    changelogData: undefined,
    expandedProviders: new Set(),
    providerDetails: undefined,
    loadingProviderDetails: false,
    changelogExpanded: false,
    updatePending: false,
    updateTarget: undefined,
    onUpdate: vi.fn(),
    onCheckUpdates: vi.fn(),
    onRemove: vi.fn(),
    onToggleProviders: vi.fn(),
    onToggleProvider: vi.fn(),
    onSaveSetting: vi.fn(),
    onToggleChangelog: vi.fn(),
    onReviewPermissions: vi.fn(async () => {}),
    onRevokePermission: vi.fn(),
    revokingPermissions: new Set(),
    onReloadRejected: vi.fn(),
    reloadRejectedPending: false,
    layoutTargetProjectName: null,
    onAddLayout: vi.fn(),
    addLayoutPending: false,
  };
}

async function renderDetail(selected = enterprise()) {
  render(<PluginDetailPanel {...detailProps(selected)} />);
  await act(async () => {
    await vi.dynamicImportSettled();
  });
}

function section(heading: string) {
  return screen
    .getByRole('heading', { name: heading })
    .closest('section') as HTMLElement;
}

beforeEach(() => {
  state.previews = [{ id: 'pane-apps', enabled: true }];
  state.capability = { isPending: false, data: true };
  state.addCalls.length = 0;
  state.navigate.mockClear();
});

describe('an installed app’s detail', () => {
  test('says what Enterprise puts in the sidebar, brings, uses and where it opens', async () => {
    await renderDetail();
    const sidebar = section('What it puts in your sidebar');
    expect(sidebar.textContent).toContain('One row under Apps');
    for (const tab of ['Dashboard', 'Calendar', 'CRM', 'Notes'])
      expect(within(sidebar).getByText(tab)).toBeTruthy();

    expect(section('What it brings').textContent).toContain('4 prompts');

    const uses = section('What it uses from Station');
    expect(uses.textContent).toContain('Send to chat');
    expect(uses.textContent).toContain('Run agents');
    expect(uses.textContent).toContain('Open the chat beside it');

    expect(section('Where it can open').textContent).toContain('Your sidebar');
  });

  test('adds the layout to my apps and opens it', async () => {
    await renderDetail();
    fireEvent.click(
      screen.getByRole('button', { name: 'Add Enterprise to my apps' }),
    );
    expect(state.addCalls).toEqual([
      { plugin: 'enterprise-layout', layoutSlug: 'enterprise' },
    ]);
    expect(state.navigate).toHaveBeenCalledWith(
      expect.stringContaining('enterprise'),
    );
  });

  test('an older host offers an update instead of the add', async () => {
    state.capability = { isPending: false, data: false };
    await renderDetail();
    expect(
      screen.queryByRole('button', { name: 'Add Enterprise to my apps' }),
    ).toBeNull();
    expect(
      screen.getByText('Update Station to add this to your apps.'),
    ).toBeTruthy();
  });

  test('with Plugin apps off there is no add, and the facts still show', async () => {
    state.previews = [];
    await renderDetail();
    expect(
      screen.queryByRole('button', { name: 'Add Enterprise to my apps' }),
    ).toBeNull();
    expect(
      screen.getByRole('heading', { name: 'What it puts in your sidebar' }),
    ).toBeTruthy();
  });

  test('a server that sends no facts shows no facts sections', async () => {
    await renderDetail(enterprise({ app: undefined }));
    expect(
      screen.queryByRole('heading', { name: 'What it puts in your sidebar' }),
    ).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Add Enterprise to my apps' }),
    ).toBeNull();
  });
});
