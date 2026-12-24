import { ConnectionsProvider } from '@kontourai/station-connect';
/**
 * @vitest-environment jsdom
 */

import { act, fireEvent, render, screen, within } from '@testing-library/react';
import type { JSX } from 'react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { captureTroubleshootSeeds } from '../components/troubleshoot/__tests__/captureTroubleshootSeeds';
import type { LayoutDefinition } from '../types';

const { getLayoutMock, reloadMock } = vi.hoisted(() => ({
  getLayoutMock: vi.fn(),
  reloadMock: vi.fn(),
}));
const turnedOffMock = vi.hoisted(() =>
  vi.fn((_component: string) => null as string | null),
);

// Mutable registry status the mocked pluginRegistry serves; tests reassign it
// (and call notifyRegistryListeners) to exercise live registry transitions.
let registryLoadStatus: {
  state: string;
  failedPluginNames: string[];
  failure?: string;
} = { state: 'loaded', failedPluginNames: [] };
const registryListeners = new Set<() => void>();
function notifyRegistryListeners() {
  for (const listener of registryListeners) listener();
}

const { mcpToolUIFrameMock } = vi.hoisted(() => ({
  mcpToolUIFrameMock: vi.fn(),
}));

// The header renders what it is GIVEN, so the double renders the tab quick
// actions it receives: that is the value the renderer has to hand across, and
// the SDK's own LayoutHeader suite owns how the dropdown looks.
const { headerProps } = vi.hoisted(() => ({
  headerProps: [] as Array<{ canLaunchPrompts?: boolean }>,
}));
vi.mock('@kontourai/station-sdk', () => ({
  FullScreenError: ({ title }: { title: string }) => <div>{title}</div>,
  LayoutHeader: ({
    title,
    tabPrompts,
    canLaunchPrompts,
  }: {
    title: string;
    tabPrompts?: Array<{ id?: string; label: string; data?: string }>;
    canLaunchPrompts?: boolean;
  }) => (
    <header data-can-launch={String(canLaunchPrompts)}>
      {headerProps.push({ canLaunchPrompts }) && null}
      {title}
      {tabPrompts?.map((entry) => (
        <button type="button" key={entry.id ?? entry.data ?? entry.label}>
          {entry.label}
        </button>
      ))}
    </header>
  ),
}));

vi.mock('../core/PluginRegistry', () => ({
  PLUGIN_INVENTORY_UNAVAILABLE_MESSAGE:
    'Station could not read the installed plugin inventory.',
  pluginRegistry: {
    reload: reloadMock,
    getLayout: getLayoutMock,
    subscribe: (listener: () => void) => {
      registryListeners.add(listener);
      return () => registryListeners.delete(listener);
    },
    getLoadStatus: () => registryLoadStatus,
    turnOff: { turnedOffPluginFor: turnedOffMock },
  },
}));

vi.mock('../components/mcp-ui/MCPToolUIFrame', () => ({
  MCPToolUIFrame: mcpToolUIFrameMock,
}));

const { flowRunConsoleMock } = vi.hoisted(() => ({
  flowRunConsoleMock: vi.fn(),
}));
vi.mock('../components/flow/FlowRunConsole', () => ({
  FlowRunConsole: (props: { projectSlug?: string }) => {
    flowRunConsoleMock(props);
    return <div>Flow run console rendered</div>;
  },
}));

vi.mock('@/utils/logger', () => ({
  log: {
    api: vi.fn(),
    plugin: vi.fn(),
  },
}));

import { LayoutRenderer } from '../layouts';
import { layoutWorkspaceShape } from '../views/layout-workspace-shape';

function PluginLayout() {
  return <div>Plugin layout rendered</div>;
}

function FallbackLayout() {
  return <div>Fallback layout rendered</div>;
}

function renderSingleTab(
  component: LayoutDefinition['tabs'][number]['component'],
  plugin?: string,
) {
  const layout: LayoutDefinition = {
    name: 'Dispatch Test Layout',
    slug: 'dispatch-test',
    plugin,
    tabs: [
      {
        id: 'main',
        label: 'Main',
        component,
      },
    ],
  };

  render(
    <ConnectionsProvider>
      <LayoutRenderer
        layout={layout}
        activeTab={layout.tabs[0]}
        activeTabId="main"
      />
    </ConnectionsProvider>,
  );
}

describe('LayoutRenderer component dispatch', () => {
  beforeEach(() => {
    registryLoadStatus = { state: 'loaded', failedPluginNames: [] };
    getLayoutMock.mockReset();
    mcpToolUIFrameMock.mockReset();
    mcpToolUIFrameMock.mockImplementation(
      ({
        component,
        fallbackComponent: FallbackComponent,
        fallbackComponentName,
      }: {
        component: { ref: string };
        fallbackComponent?: () => JSX.Element;
        fallbackComponentName?: string;
      }) => (
        <div>
          <div>MCP frame rendered: {component.ref}</div>
          {fallbackComponentName ? (
            <div>Fallback name: {fallbackComponentName}</div>
          ) : null}
          {FallbackComponent ? <FallbackComponent /> : null}
        </div>
      ),
    );
  });

  test('renders legacy string components through the plugin registry', () => {
    getLayoutMock.mockReturnValue(PluginLayout);

    renderSingleTab('legacy-layout');

    expect(getLayoutMock).toHaveBeenCalledWith('legacy-layout');
    expect(screen.getByText('Plugin layout rendered')).toBeTruthy();
  });

  test('does not classify a declared plugin component as unsupported before the lazy registry settles', () => {
    registryLoadStatus = { state: 'loading', failedPluginNames: [] };
    getLayoutMock.mockReturnValue(undefined);

    renderSingleTab('knowledge-library');

    expect(
      screen.getByRole('status', { name: 'Loading extension layout' }),
    ).toBeTruthy();
    expect(screen.queryByText('Unsupported layout tab')).toBeNull();

    getLayoutMock.mockReturnValue(PluginLayout);
    act(() => {
      registryLoadStatus = { state: 'ready', failedPluginNames: [] };
      notifyRegistryListeners();
    });

    expect(screen.getByText('Plugin layout rendered')).toBeTruthy();
    expect(
      screen.queryByRole('status', { name: 'Loading extension layout' }),
    ).toBeNull();
  });

  test.each([
    'knowledge-sources',
    { kind: 'plugin-component' as const, name: 'knowledge-sources' },
  ])('offers extension review in a blocked app tab (%j)', (component) => {
    // The plugin IS installed server-side; its bundle was refused by policy.
    // The slot names that refusal and reviews access in place.
    registryLoadStatus = {
      state: 'degraded',
      failedPluginNames: [],
      failure: 'remote-isolation',
    };
    getLayoutMock.mockReturnValue(undefined);

    renderSingleTab(component);

    expect(screen.getByText('Extensions are off on this device')).toBeTruthy();
    expect(
      screen.getByText(
        'This view needs extension code from the selected Station.',
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/not installed or registered/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Review and enable' }));
    expect(
      screen.getByRole('dialog', { name: /Allow extensions from/ }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
    expect(
      screen.getByText(
        'This view needs extension code from the selected Station.',
      ),
    ).toBeTruthy();
  });

  /**
   * S3 SQ-6, authority model E-7: a plugin turned off after its code ran in
   * this window says so, and offers the reload that stops code which ignored
   * disposal, instead of claiming the component is missing.
   */
  test('a plugin withdrawn after it ran here says it is no longer available, with Reload', () => {
    registryLoadStatus = { state: 'ready', failedPluginNames: [] };
    getLayoutMock.mockReturnValue(undefined);
    turnedOffMock.mockImplementation((component) =>
      component === 'drops-board' ? 'Drops' : null,
    );
    try {
      renderSingleTab(
        { kind: 'plugin-component', name: 'drops-board' },
        'drops',
      );
      expect(screen.getByText('Drops is no longer available.')).toBeTruthy();
      expect(
        screen.getByText('Reload to stop it in this window.'),
      ).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Reload' })).toBeTruthy();
      expect(screen.queryByText(/not installed or registered/)).toBeNull();
    } finally {
      turnedOffMock.mockReset();
      turnedOffMock.mockImplementation(() => null);
    }
  });

  test('names an unreadable plugin inventory instead of claiming the component is not installed, and retries the read', () => {
    reloadMock.mockReset();
    registryLoadStatus = {
      state: 'degraded',
      failedPluginNames: [],
      failure: 'registry-unavailable',
    };
    getLayoutMock.mockReturnValue(undefined);

    renderSingleTab('knowledge-sources');

    expect(screen.getByText("Couldn't load extensions")).toBeTruthy();
    expect(
      screen.getByText(
        'Station could not read the installed plugin inventory.',
      ),
    ).toBeTruthy();
    expect(screen.queryByText('Unsupported layout tab')).toBeNull();
    expect(screen.queryByText(/not installed or registered/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(reloadMock).toHaveBeenCalledTimes(1);
  });

  test.each([
    {
      component: { kind: 'plugin-component' as const, name: 'demo-workspace' },
      plugin: undefined,
    },
    { component: 'capture', plugin: 'demo' },
  ])(
    'retries a failed app and renders its recovered tab ($component)',
    ({ component, plugin }) => {
      reloadMock.mockReset();
      registryLoadStatus = {
        state: 'degraded',
        failedPluginNames: ['demo'],
        failure: 'bundle-load-failure',
      };
      renderSingleTab(component, plugin);
      expect(screen.queryByText('Unsupported layout tab')).toBeNull();
      expect(screen.getByText(/check for a Station update/)).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
      expect(reloadMock).toHaveBeenCalledTimes(1);
      act(() => {
        registryLoadStatus = { state: 'ready', failedPluginNames: [] };
        getLayoutMock.mockReturnValue(PluginLayout);
        notifyRegistryListeners();
      });
      expect(screen.getByText('Plugin layout rendered')).toBeTruthy();
    },
  );

  test('keeps the uninstalled wording when a different plugin failed', () => {
    registryLoadStatus = {
      state: 'degraded',
      failedPluginNames: ['other-plugin'],
      failure: 'bundle-load-failure',
    };
    getLayoutMock.mockReturnValue(undefined);

    renderSingleTab('knowledge-sources', 'knowledge');

    expect(
      screen.getByText(
        'Plugin layout component "knowledge-sources" is not installed or registered.',
      ),
    ).toBeTruthy();
  });

  test('keeps the uninstalled wording when the registry loaded without refusal', () => {
    getLayoutMock.mockReturnValue(undefined);

    renderSingleTab('knowledge-sources');

    expect(
      screen.getByText(
        'Plugin layout component "knowledge-sources" is not installed or registered.',
      ),
    ).toBeTruthy();
  });

  test('a live registry reload swaps a mounted fallback for the registered layout', () => {
    // Consent granted without a page reload: the registry re-initializes,
    // registers the plugin, and notifies — the stranded fallback must
    // re-resolve into the real component.
    registryLoadStatus = {
      state: 'degraded',
      failedPluginNames: [],
      failure: 'remote-isolation',
    };
    getLayoutMock.mockReturnValue(undefined);

    renderSingleTab('knowledge-sources');
    expect(screen.getByText('Extensions are off on this device')).toBeTruthy();

    act(() => {
      registryLoadStatus = { state: 'loaded', failedPluginNames: [] };
      getLayoutMock.mockReturnValue(PluginLayout);
      notifyRegistryListeners();
    });

    expect(screen.getByText('Plugin layout rendered')).toBeTruthy();
    expect(screen.queryByText('Extensions are off on this device')).toBeNull();
  });

  test('renders structured plugin refs through the plugin registry', () => {
    getLayoutMock.mockReturnValue(PluginLayout);

    renderSingleTab({ kind: 'plugin-component', name: 'structured-layout' });

    expect(getLayoutMock).toHaveBeenCalledWith('structured-layout');
    expect(screen.getByText('Plugin layout rendered')).toBeTruthy();
  });

  test('renders explicitly allowlisted builtin components without plugin lookup', () => {
    renderSingleTab({ kind: 'builtin-component', name: 'default' });

    expect(getLayoutMock).not.toHaveBeenCalled();
    expect(screen.getByText('Dispatch Test Layout')).toBeTruthy();
    expect(screen.getByText('Open Chat')).toBeTruthy();
  });

  test('renders unsupported state for unknown builtin components', () => {
    renderSingleTab({ kind: 'builtin-component', name: 'not-registered' });

    expect(getLayoutMock).not.toHaveBeenCalled();
    expect(screen.getByText('Unsupported layout tab')).toBeTruthy();
    expect(
      screen.getByText(
        'Builtin layout component "not-registered" is not supported.',
      ),
    ).toBeTruthy();
  });

  // #4470.
  test('an unsupported layout tab offers Troubleshoot seeded with its detail', () => {
    window.history.pushState({}, '', '/projects/demo/layouts/main');
    const capture = captureTroubleshootSeeds();
    try {
      renderSingleTab({ kind: 'builtin-component', name: 'not-registered' });
      fireEvent.click(screen.getByRole('button', { name: 'Troubleshoot' }));
      expect(capture.seeds).toEqual([
        {
          route: '/projects/demo/layouts/main',
          errorSummary:
            'unsupported-layout-tab: Builtin layout component "not-registered" is not supported.',
        },
      ]);
    } finally {
      capture.stop();
      window.history.pushState({}, '', '/');
    }
  });

  test('renders unsupported state for unknown component kinds', () => {
    renderSingleTab({ kind: 'future-component', name: 'later' } as any);

    expect(getLayoutMock).not.toHaveBeenCalled();
    expect(screen.getByText('Unsupported layout tab')).toBeTruthy();
    expect(
      screen.getByText(
        'This layout tab uses an unsupported layout component reference.',
      ),
    ).toBeTruthy();
  });

  test('renders MCP dispatch through the MCP UI frame without plugin lookup', () => {
    renderSingleTab({ kind: 'mcp-tool-ui', ref: 'server/tool' });

    expect(getLayoutMock).not.toHaveBeenCalled();
    expect(mcpToolUIFrameMock).toHaveBeenCalledWith(
      expect.objectContaining({
        component: { kind: 'mcp-tool-ui', ref: 'server/tool' },
      }),
      undefined,
    );
    expect(screen.getByText('MCP frame rendered: server/tool')).toBeTruthy();
  });

  test('passes resolved plugin fallback component to the MCP UI frame', () => {
    getLayoutMock.mockReturnValue(FallbackLayout);

    renderSingleTab({
      kind: 'mcp-tool-ui',
      ref: 'server/tool',
      fallbackComponent: 'plugin-fallback',
    } as any);

    expect(getLayoutMock).toHaveBeenCalledWith('plugin-fallback');
    expect(mcpToolUIFrameMock).toHaveBeenCalledWith(
      expect.objectContaining({
        component: {
          kind: 'mcp-tool-ui',
          ref: 'server/tool',
          fallbackComponent: 'plugin-fallback',
        },
        fallbackComponent: expect.any(Function),
        fallbackComponentName: 'plugin-fallback',
      }),
      undefined,
    );
    expect(screen.getByText('Fallback layout rendered')).toBeTruthy();
  });

  test('renders a standard Kit view as escaped, read-only metadata', () => {
    const layout: LayoutDefinition & {
      kit: {
        contributionRef: string;
        standardViews: Array<{
          tabId: string;
          projection: string;
          schemaRef: string;
          readOnly: boolean;
        }>;
      };
    } = {
      name: 'Kit layout',
      slug: 'kit-layout',
      tabs: [
        {
          id: 'kit-standard-1',
          label: 'Summary',
          component: { kind: 'builtin-component', name: 'kit-standard-view' },
        },
      ],
      kit: {
        contributionRef: '<untrusted-kit>',
        standardViews: [
          {
            tabId: 'kit-standard-1',
            projection: '<summary>',
            schemaRef: 'https://example.test/schema',
            readOnly: true,
          },
        ],
      },
    };

    render(
      <LayoutRenderer
        layout={layout}
        activeTab={layout.tabs[0]}
        activeTabId="kit-standard-1"
      />,
    );

    const view = screen.getByLabelText('Read-only Kit view');
    expect(view).toBeTruthy();
    expect(within(view).getByText('Read-only')).toBeTruthy();
    expect(view.querySelector('details pre')?.textContent).toContain(
      '"projection": "<summary>"',
    );
    expect(view.querySelector('pre')?.textContent).toContain('<untrusted-kit>');
    expect(mcpToolUIFrameMock).not.toHaveBeenCalled();
  });
  // The chain a tab quick action travels: LayoutView maps the stored config to
  // `tabs[].skills`, LayoutRenderer hands that to LayoutHeader, and the header
  // opens a dropdown for it. The rename broke the middle of that chain and
  // nothing noticed, because a missing quick action renders as nothing at all
  //
  test('a tab skill is offered as a quick action', () => {
    const layout: LayoutDefinition = {
      name: 'Quick Action Layout',
      slug: 'quick-action',
      tabs: [
        {
          id: 'main',
          label: 'Main',
          component: 'legacy-layout',
          skills: [
            {
              type: 'prompt',
              label: 'Summarise the day',
              data: 'summarise',
            },
          ],
        },
      ],
    };
    getLayoutMock.mockReturnValue(PluginLayout);

    render(
      <LayoutRenderer
        layout={layout}
        activeTab={layout.tabs[0]}
        activeTabId="main"
        onLaunchPrompt={vi.fn()}
      />,
    );

    expect(
      screen.getByRole('button', { name: 'Summarise the day' }),
    ).toBeTruthy();
  });

  // The retired key must not keep working by accident.
  test('a tab still carrying the retired prompts key offers no quick actions', () => {
    const layout = {
      name: 'Retired Key Layout',
      slug: 'retired-key',
      tabs: [
        {
          id: 'main',
          label: 'Main',
          component: 'legacy-layout',
          prompts: [
            { type: 'prompt', label: 'Summarise the day', data: 'summarise' },
          ],
        },
      ],
    } as unknown as LayoutDefinition;
    getLayoutMock.mockReturnValue(PluginLayout);

    render(
      <LayoutRenderer
        layout={layout}
        activeTab={layout.tabs[0]}
        activeTabId="main"
      />,
    );

    expect(
      screen.queryByRole('button', { name: 'Summarise the day' }),
    ).toBeNull();
  });
});

/**
 * #2090 — a layout tab whose plugin the viewer cannot see.
 *
 * Driven through the REAL `layoutWorkspaceShape` and the REAL
 * `LayoutRenderer`, deliberately: `LayoutView.test.tsx` and
 * `PersonalBoardView.test.tsx` both STUB the renderer, so a test at those
 * layers proves nothing about the branch that renders.
 */
describe('a layout tab the server would not describe', () => {
  const HIDDEN_PLUGIN = 'secret-notes';

  function renderWithVerdict(
    paneReferences: { unavailableTabIds: readonly string[] } | undefined,
    tabs: Array<Record<string, unknown>>,
  ) {
    const shape = layoutWorkspaceShape(
      {
        slug: 'plugin-layout',
        name: 'Plugin layout',
        config: { tabs },
        ...(paneReferences ? { paneReferences } : {}),
      },
      {
        annotateAgentRef: (item) => item,
        reviewPluginAction: (item) => item,
        hostOwnsGlobalActions: false,
      },
    );
    render(
      <LayoutRenderer
        layout={shape as unknown as LayoutDefinition}
        activeTab={shape?.tabs[0] as never}
        activeTabId={shape?.tabs[0]?.id}
      />,
    );
  }

  test('renders one causeless sentence instead of a false cause', () => {
    // The bundle never loaded, so without the verdict this slot resolves to
    // the unsupported placeholder and asserts a cause the server never
    // derived and that is FALSE — the plugin is installed.
    getLayoutMock.mockReturnValue(undefined);

    renderWithVerdict({ unavailableTabIds: ['notes'] }, [
      { id: 'notes', label: 'Notes', component: 'notes-view' },
    ]);

    expect(screen.getByText('This tab is not available.')).toBeTruthy();
    const rendered = document.body.textContent ?? '';
    for (const forbidden of [
      'not installed',
      'reinstall',
      'operator',
      'Operator',
      'Settings',
      'registered',
      HIDDEN_PLUGIN,
    ]) {
      expect(rendered).not.toContain(forbidden);
    }
  });

  test('the same tab WITHOUT the verdict still reads as uninstalled', () => {
    // The control, and the reason the branch above is load-bearing: this is
    // exactly the sentence #2090 exists to replace, still produced when no
    // verdict says otherwise.
    getLayoutMock.mockReturnValue(undefined);

    renderWithVerdict(undefined, [
      { id: 'notes', label: 'Notes', component: 'notes-view' },
    ]);

    expect(
      screen.getByText(
        'Plugin layout component "notes-view" is not installed or registered.',
      ),
    ).toBeTruthy();
    expect(screen.queryByText('This tab is not available.')).toBeNull();
  });

  test('a tab the verdict does not name renders its component', () => {
    getLayoutMock.mockReturnValue(PluginLayout);

    renderWithVerdict({ unavailableTabIds: ['other'] }, [
      { id: 'notes', label: 'Notes', component: 'notes-view' },
    ]);

    expect(screen.getByText('Plugin layout rendered')).toBeTruthy();
    expect(screen.queryByText('This tab is not available.')).toBeNull();
  });

  /**
   * #2157 review M1: `SDKAdapter`'s `boundProjectSlug` rewrites the SDK's
   * navigation, which plugin tabs read — but the built-in `flow-run-console`
   * tab reads the UI's own `NavigationContext`, so a docked Layout of
   * project B carrying it showed project A's runs. The registry entry now
   * passes the renderer's `boundProjectSlug` through; reverting it to the
   * bare `<FlowRunConsole />` reds the first assertion. The second is the
   * route-bound hosts' contract: no prop, no rewrite.
   */
  test('the flow-run-console tab receives the host-bound project, and none when the host binds none', () => {
    const layout: LayoutDefinition = {
      name: 'Runs',
      slug: 'runs',
      tabs: [
        {
          id: 'runs',
          label: 'Runs',
          component: { kind: 'builtin-component', name: 'flow-run-console' },
        },
      ],
    };
    render(
      <LayoutRenderer
        layout={layout}
        activeTab={layout.tabs[0]}
        activeTabId="runs"
        boundProjectSlug="beta"
      />,
    );
    expect(screen.getByText('Flow run console rendered')).toBeTruthy();
    expect(flowRunConsoleMock).toHaveBeenLastCalledWith({
      projectSlug: 'beta',
    });

    flowRunConsoleMock.mockClear();
    render(
      <LayoutRenderer
        layout={layout}
        activeTab={layout.tabs[0]}
        activeTabId="runs"
      />,
    );
    expect(flowRunConsoleMock).toHaveBeenLastCalledWith({
      projectSlug: undefined,
    });
  });

  test('an `unavailable` flag persisted into a stored tab cannot forge one', () => {
    // The flag is a RESPONSE verdict. `layoutWorkspaceShape` builds each tab
    // explicitly and never copies a stored value, which is what stops a
    // caller writing `config.tabs[0].unavailable` into their own record and
    // having it honoured.
    getLayoutMock.mockReturnValue(PluginLayout);

    renderWithVerdict(undefined, [
      {
        id: 'notes',
        label: 'Notes',
        component: 'notes-view',
        unavailable: true,
      },
    ]);

    expect(screen.getByText('Plugin layout rendered')).toBeTruthy();
    expect(screen.queryByText('This tab is not available.')).toBeNull();
  });
});

/**
 * #2171: the host's `canLaunchPrompts` is ONE declaration the header and the
 * tabs both obey. The header is told (so it renders no launcher-dependent
 * control), and a tab is handed no `onLaunchPrompt` even when the host also
 * passed one — otherwise a plugin tab would launch through a handler the
 * header was told does not exist.
 */
describe('LayoutRenderer canLaunchPrompts (#2171)', () => {
  const seen: Array<{ onLaunchPrompt: unknown }> = [];
  function ProbeTab(props: { onLaunchPrompt?: unknown }) {
    seen.push({ onLaunchPrompt: props.onLaunchPrompt });
    return <div>Probe tab rendered</div>;
  }
  const layout: LayoutDefinition = {
    name: 'Prompted',
    slug: 'prompted',
    tabs: [{ id: 'main', label: 'Main', component: 'probe' }],
  };

  beforeEach(() => {
    seen.length = 0;
    headerProps.length = 0;
    getLayoutMock.mockImplementation((name: string) =>
      name === 'probe' ? ProbeTab : undefined,
    );
  });

  test('with a launcher: the header and tab can launch prompts', () => {
    const launch = vi.fn();
    render(
      <LayoutRenderer
        layout={layout}
        activeTab={layout.tabs[0]}
        activeTabId="main"
        onLaunchPrompt={launch}
      />,
    );
    expect(headerProps).toEqual([{ canLaunchPrompts: true }]);
    expect(seen).toEqual([{ onLaunchPrompt: launch }]);
  });

  test('false: the header is told and the tab receives no launcher, even when one was passed', () => {
    const launch = vi.fn();
    render(
      <LayoutRenderer
        layout={layout}
        activeTab={layout.tabs[0]}
        activeTabId="main"
        canLaunchPrompts={false}
        onLaunchPrompt={launch}
      />,
    );
    expect(headerProps).toEqual([{ canLaunchPrompts: false }]);
    expect(seen).toEqual([{ onLaunchPrompt: undefined }]);
  });
});
