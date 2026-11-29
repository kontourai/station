/**
 * @vitest-environment jsdom
 */

import { fireEvent, render, screen } from '@testing-library/react';
import { Suspense } from 'react';
import { describe, expect, test, vi } from 'vitest';

let isBlockingFullScreen = false;
let providerMounts = 0;
let providerUnmounts = 0;
// AppViewContent reads no onboarding state: project creation is never gated
// by the setup launcher. The hook is still mocked as blocking in the
// project-new test below, so a gate that starts reading it goes red there.
vi.mock('../contexts/onboarding-setup-store', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('../contexts/onboarding-setup-store')
  >()),
  useOnboardingSetupState: () => ({
    visible: isBlockingFullScreen,
    isBlockingFullScreen,
    content: isBlockingFullScreen ? { title: 'Setup' } : null,
    dismiss: vi.fn(),
  }),
}));

vi.mock('@kontourai/station-sdk', () => ({
  FullScreenLoader: ({ label }: { label: string }) => <div>{label}</div>,
  // Read for the flags that decide which Customize items this Station offers.
  useFeaturePreviewsQuery: () => ({ data: [] }),
}));

vi.mock('../components/modals/NewProjectModal', () => ({
  NewProjectModal: () => <div data-testid="new-project-modal">New Project</div>,
}));
vi.mock('../pages/NotificationsPage', () => ({
  NotificationsPage: () => <div>Notifications</div>,
}));
vi.mock('../pages/ProfilePage', () => ({
  ProfilePage: () => <div>Profile</div>,
}));
vi.mock('../views/AgentConnectionView', () => ({
  AgentConnectionView: () => <div>AgentConnection</div>,
}));
vi.mock('../views/AgentsView', () => ({
  AgentsView: () => (
    <div data-testid="agents-view">
      Agents
      <button type="button">Agent row</button>
    </div>
  ),
}));
vi.mock('../views/GuidanceView', () => ({
  GuidanceView: () => <div>Skills page</div>,
}));
vi.mock('../views/connections-hub/ComputersPage', () => ({
  ComputersPage: () => <div>ComputersPage</div>,
}));
vi.mock('../views/customize/CustomizeLanding', () => ({
  CustomizeLanding: () => <div>CustomizeLanding</div>,
}));
// The Customize list reads every item's data; this suite is about where it
// sits and that it stays mounted, so a stand-in records its mounts.
let customizeNavMounts = 0;
vi.mock('../views/customize/CustomizeNav', async () => {
  const { useEffect } = await import('react');
  return {
    CustomizeNav: ({ activeId }: { activeId: string | null }) => {
      useEffect(() => {
        customizeNavMounts += 1;
      }, []);
      return <nav aria-label="Customize" data-active={activeId ?? ''} />;
    },
  };
});
vi.mock('../views/IntegrationsView', () => ({
  IntegrationsView: () => <div>Integrations</div>,
}));
vi.mock('../views/KnowledgeConnectionView', () => ({
  KnowledgeConnectionView: () => <div>Knowledge</div>,
}));
vi.mock('../views/HomeView', () => ({
  HomeView: () => <div data-testid="home-view">Home</div>,
}));
vi.mock('../views/DeveloperView', () => ({
  DeveloperView: () => <div>Developer</div>,
}));
vi.mock('../views/apps/AppsView', () => ({
  AppsView: () => <div>Apps</div>,
}));
vi.mock('../views/ProjectPage', () => ({
  ProjectPage: () => <div>Project</div>,
}));
vi.mock('../views/ProjectSettingsView', () => ({
  ProjectSettingsView: () => <div>ProjectSettings</div>,
}));
// Publishes a page title the way a real split-pane view does, so the header's
// behaviour across a route change is observable here rather than only in
// `PageFrame`'s own tests.
vi.mock('../views/ProviderSettingsView', async () => {
  const { usePageHeader } = await import(
    '../components/page-frame/page-frame-context'
  );
  const { useEffect, useRef } = await import('react');
  return {
    ProviderSettingsView: () => {
      usePageHeader({ title: 'Providers' });
      const instance = useRef(`provider-${providerMounts + 1}`);
      useEffect(() => {
        providerMounts += 1;
        return () => {
          providerUnmounts += 1;
        };
      }, []);
      return (
        <div data-provider-instance={instance.current}>ProviderSettings</div>
      );
    },
  };
});
// The Customize section frame wraps every connection-backed item and reads
// live query state; this suite is about the page header across a route
// change, so it stands in for the frame's own chrome and keeps publishing
// whatever title the wrapped view publishes.
vi.mock('../views/CustomizeSectionFrame', () => ({
  CustomizeSectionFrame: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
}));
vi.mock('../views/RegistryView', () => ({
  RegistryView: () => <div>Registry</div>,
}));
vi.mock('../views/ScheduleView', () => ({
  ScheduleView: () => <div data-testid="schedule-view">Schedule</div>,
}));
vi.mock('../views/ConsoleBoardView', () => ({
  ConsoleBoardView: () => <div>ConsoleBoard</div>,
}));
vi.mock('../views/SettingsView', () => ({
  SettingsView: () => <div data-testid="settings-view">Settings</div>,
}));
vi.mock('../views/SkillsView', () => ({ SkillsView: () => <div>Skills</div> }));
vi.mock('../views/TaskWorkspaceView', () => ({
  TaskWorkspaceView: ({ taskId }: { taskId: string }) => (
    <div data-testid="task-workspace-view">Task {taskId}</div>
  ),
}));
vi.mock('../app-shell/RouteViewBoundary', () => ({
  RouteViewBoundary: ({
    children,
    routeKey,
  }: {
    children: React.ReactNode;
    routeKey: string;
  }) => (
    <div data-route-key={routeKey}>
      <Suspense fallback={<div>Loading route</div>}>{children}</Suspense>
    </div>
  ),
}));
vi.mock('../app-shell/ProjectLayoutRenderer', () => ({
  ProjectLayoutRenderer: () => <div>Layout</div>,
}));

import type { AccountPreferencesPatch } from '@kontourai/station-contracts/account-preferences';
import { AppViewContent } from '../app-shell/AppViewContent';
import { AccountPreferencesContext } from '../contexts/AccountPreferencesContext';

const baseProps = {
  agents: [],
  apiBase: 'http://localhost:3242',
  availableModels: [],
  onNavigate: vi.fn(),
  onShowHome: vi.fn(),
  onReturnToOutlet: vi.fn(),
  onSettingsSaved: vi.fn(),
};

describe('AppViewContent — R3 un-stacking', () => {
  test('renders the route frame declared for the route, and nothing for a route with none', async () => {
    const { container, unmount } = render(
      <AppViewContent {...baseProps} currentView={{ type: 'schedule' }} />,
    );
    await screen.findByRole('heading', { level: 1, name: 'Automations' });
    expect(container.querySelector('.page-frame__header')).not.toBeNull();
    unmount();

    // `home` is the recorded exception: its own is a prompt, so the shell
    // must not put a page header above it.
    const home = render(
      <AppViewContent {...baseProps} currentView={{ type: 'home' }} />,
    );
    await screen.findByTestId('home-view');
    expect(home.container.querySelector('.page-frame__header')).toBeNull();
  });

  test('wraps every route in the shared entrance, split-pane routes included', async () => {
    // SHELL-05: the entrance used to live on `.page`, which the eight
    // split-pane routes never render — Agents is one of them, so it had no
    // page-level entrance at all. The wrapper is the seam every route passes
    // through, which is what makes that inherited rather than re-declared.
    const { rerender } = render(
      <AppViewContent {...baseProps} currentView={{ type: 'agents' }} />,
    );
    expect(
      (await screen.findByTestId('agents-view')).closest('.route-transition'),
    ).not.toBeNull();

    rerender(
      <AppViewContent {...baseProps} currentView={{ type: 'schedule' }} />,
    );
    expect(
      (await screen.findByTestId('schedule-view')).closest('.route-transition'),
    ).not.toBeNull();
  });

  test('remounts the entrance wrapper on a route change so it replays', async () => {
    // A cached route chunk swaps synchronously; without a keyed remount the
    // wrapper element survives and a CSS animation that already ran does not
    // run again, so the second visit to a route would enter with no motion.
    const { rerender } = render(
      <AppViewContent {...baseProps} currentView={{ type: 'schedule' }} />,
    );
    const first = (await screen.findByTestId('schedule-view')).closest(
      '.route-transition',
    );
    rerender(
      <AppViewContent {...baseProps} currentView={{ type: 'settings' }} />,
    );
    const second = (await screen.findByTestId('settings-view')).closest(
      '.route-transition',
    );
    expect(second).not.toBeNull();
    expect(second).not.toBe(first);
  });

  test('lazy-loads the Task workspace with a Task-specific route boundary key', async () => {
    const { rerender } = render(
      <AppViewContent
        {...baseProps}
        currentView={{ type: 'task', taskId: 'task-alpha' }}
      />,
    );
    expect((await screen.findByTestId('task-workspace-view')).textContent).toBe(
      'Task task-alpha',
    );
    expect(
      screen
        .getByTestId('task-workspace-view')
        .closest('[data-route-key]')
        ?.getAttribute('data-route-key'),
    ).toBe('task:task-alpha');

    rerender(
      <AppViewContent
        {...baseProps}
        currentView={{ type: 'task', taskId: 'task-beta' }}
      />,
    );
    expect((await screen.findByTestId('task-workspace-view')).textContent).toBe(
      'Task task-beta',
    );
    expect(
      screen
        .getByTestId('task-workspace-view')
        .closest('[data-route-key]')
        ?.getAttribute('data-route-key'),
    ).toBe('task:task-beta');
  });
  test('a setup reminder cannot suppress explicit project creation', async () => {
    isBlockingFullScreen = true;

    render(
      <AppViewContent
        {...baseProps}
        currentView={{ type: 'project-new' }}
        projectsLoading={false}
      />,
    );

    expect(await screen.findByTestId('new-project-modal')).toBeTruthy();
  });
});

describe('AppViewContent — the page header while a route loads', () => {
  // The frame is above Suspense, so on a cold load the header renders before
  // the view that would publish its title exists. Both assertions below are
  // deliberately made SYNCHRONOUSLY, before the lazy chunk resolves — that
  // window is the whole subject.
  test('names the route from the first paint, before its chunk resolves', () => {
    render(
      <AppViewContent
        {...baseProps}
        currentView={{ type: 'connections-models' }}
      />,
    );

    expect(screen.getByText('Loading route')).toBeTruthy();
    const heading = screen.getByRole('heading', { level: 1 });
    // The Customize list's own word for this item, from
    // `destination-registry.ts`, not a second copy written into the frame
    // table.
    expect(heading.textContent).toBe('Providers');
  });

  test('shows the arriving route’s name while it loads, never the departing one’s title', async () => {
    const { rerender } = render(
      <AppViewContent
        {...baseProps}
        currentView={{ type: 'connections-models' }}
      />,
    );
    await screen.findByText('ProviderSettings');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(
      'Providers',
    );

    rerender(
      <AppViewContent
        {...baseProps}
        currentView={{ type: 'apps', tab: 'library' }}
      />,
    );

    // Apps' chunk has not resolved yet: the header must already say Apps
    // rather than keep naming the page the user just left.
    expect(screen.getByText('Loading route')).toBeTruthy();
    const heading = screen.getByRole('heading', { level: 1 });
    expect(heading.textContent).not.toBe('Providers');
    expect(heading.textContent).toBe('Apps');
  });
});

describe('AppViewContent — not-found', () => {
  test('renders ErrorState with role="alert" and a Go home action for unmatched routes', () => {
    const onShowHome = vi.fn();
    const onReturnToOutlet = vi.fn();

    render(
      <AppViewContent
        {...baseProps}
        onShowHome={onShowHome}
        onReturnToOutlet={onReturnToOutlet}
        currentView={{ type: 'not-found', path: '/nowhere' }}
      />,
    );

    const alert = screen.getByRole('alert');
    expect(alert).toBeTruthy();
    expect(screen.getByText('Page not found')).toBeTruthy();

    // #1523: "Go home" says Home, so it means the Home surface — not a return
    // to `/` and whatever occupies `main`.
    fireEvent.click(screen.getByRole('button', { name: 'Go home' }));
    expect(onShowHome).toHaveBeenCalledTimes(1);
    expect(onReturnToOutlet).not.toHaveBeenCalled();
  });
});

describe('AppViewContent — the Customize page', () => {
  test('puts the Customize list beside the landing and each item, and keeps it mounted between them', async () => {
    customizeNavMounts = 0;
    const { rerender } = render(
      <AppViewContent {...baseProps} currentView={{ type: 'customize' }} />,
    );
    await screen.findByText('CustomizeLanding');
    const nav = await screen.findByRole('navigation', { name: 'Customize' });
    expect(nav.getAttribute('data-active')).toBe('customize');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(
      'Customize',
    );
    for (const [view, active] of [
      [{ type: 'connections-models' }, 'providers'],
      [{ type: 'connections-engines' }, 'engines'],
      [{ type: 'agents' }, 'agents'],
    ] as const) {
      rerender(<AppViewContent {...baseProps} currentView={view} />);
      expect(
        screen
          .getByRole('navigation', { name: 'Customize' })
          .getAttribute('data-active'),
      ).toBe(active);
    }
    // One mount across four routes: moving between items does not reload it.
    expect(customizeNavMounts).toBe(1);
  });

  test('names Customize above every item page as the way back, and not above the landing', async () => {
    const { rerender } = render(
      <AppViewContent {...baseProps} currentView={{ type: 'customize' }} />,
    );
    await screen.findByText('CustomizeLanding');
    expect(screen.queryByRole('link', { name: 'Customize' })).toBeNull();
    // Agents and Skills publish no eyebrow of their own; they still get one.
    for (const view of [{ type: 'agents' }, { type: 'guidance' }] as const) {
      rerender(<AppViewContent {...baseProps} currentView={view} />);
      const back = screen.getByRole('link', { name: 'Customize' });
      expect(back.getAttribute('href')).toBe('/customize');
      expect(back.closest('.page__label')).toBeTruthy();
    }
  });

  test('leaves the list off pages that are not Customize items', async () => {
    for (const view of [
      { type: 'apps', tab: 'discover' },
      { type: 'apps', tab: 'library' },
      { type: 'settings' },
      { type: 'connections-computers' },
    ] as const) {
      const { unmount } = render(
        <AppViewContent {...baseProps} currentView={view} />,
      );
      expect(
        screen.queryByRole('navigation', { name: 'Customize' }),
      ).toBeNull();
      unmount();
    }
  });
});

describe('AppViewContent — Connections surface continuity', () => {
  test('keeps a section wrapper mounted across its exact list/edit routes', async () => {
    providerMounts = 0;
    providerUnmounts = 0;
    const { container, rerender } = render(
      <AppViewContent
        {...baseProps}
        currentView={{ type: 'connections-models' }}
      />,
    );
    await screen.findByText('ProviderSettings');
    const surface = container.querySelector('.route-transition');
    const providerInstance = container
      .querySelector('[data-provider-instance]')
      ?.getAttribute('data-provider-instance');
    expect(providerMounts).toBe(1);
    expect(
      container
        .querySelector('[data-route-key]')
        ?.getAttribute('data-route-key'),
    ).toBe('connections-models');

    rerender(
      <AppViewContent
        {...baseProps}
        currentView={{ type: 'connections-model-edit', id: 'model-1' }}
      />,
    );
    expect(container.querySelector('.route-transition')).toBe(surface);
    expect(
      container
        .querySelector('[data-provider-instance]')
        ?.getAttribute('data-provider-instance'),
    ).toBe(providerInstance);
    expect(providerMounts).toBe(1);
    expect(providerUnmounts).toBe(0);
    expect(
      container
        .querySelector('[data-route-key]')
        ?.getAttribute('data-route-key'),
    ).toBe('connections-model-edit:model-1');

    rerender(
      <AppViewContent
        {...baseProps}
        currentView={{ type: 'connections-models' }}
      />,
    );
    expect(
      container
        .querySelector('[data-provider-instance]')
        ?.getAttribute('data-provider-instance'),
    ).toBe(providerInstance);
    expect(providerMounts).toBe(1);
    expect(providerUnmounts).toBe(0);
  });
});

describe('AppViewContent — Agents surface continuity', () => {
  test('selecting an agent keeps keyboard focus in the list (#2992)', async () => {
    // Enter on a row navigates `agents` -> `agent-edit:<slug>`. A remount of
    // the surface there detaches the focused row, and the browser hands focus
    // to <body>, so the next key did nothing.
    const { container, rerender } = render(
      <AppViewContent {...baseProps} currentView={{ type: 'agents' }} />,
    );
    const row = await screen.findByRole('button', { name: 'Agent row' });
    const surface = container.querySelector('.route-transition');
    row.focus();
    expect(document.activeElement).toBe(row);

    for (const view of [
      { type: 'agent-edit', slug: 'a' },
      { type: 'agent-edit', slug: 'b' },
      { type: 'agent-new' },
      { type: 'agents' },
    ] as const) {
      rerender(<AppViewContent {...baseProps} currentView={view} />);
      expect(container.querySelector('.route-transition')).toBe(surface);
      expect(row.isConnected).toBe(true);
      expect(document.activeElement).toBe(row);
    }
    // The boundary still sees each exact route, so pending and error state
    // stay per record.
    rerender(
      <AppViewContent
        {...baseProps}
        currentView={{ type: 'agent-edit', slug: 'a' }}
      />,
    );
    expect(
      container
        .querySelector('[data-route-key]')
        ?.getAttribute('data-route-key'),
    ).toBe('agent-edit:a');
  });
});

describe('AppViewContent — catalogue pages', () => {
  // Only a catalogue page renders a catalogue. A registry view built in
  // code with no tab, or naming the removed agent catalogue or the Plugins
  // tab, shows Apps › Discover, where its address redirects.
  test.each([
    [{ type: 'registry' }],
    [{ type: 'registry', tab: 'agents' }],
    [{ type: 'registry', tab: 'plugins' }],
  ] as const)('%o shows Apps, not a catalogue', async (view) => {
    render(<AppViewContent {...baseProps} currentView={view} />);
    expect(await screen.findByText('Apps')).toBeTruthy();
    expect(screen.queryByText('Registry')).toBeNull();
  });

  test('a catalogue page renders its catalogue', async () => {
    render(
      <AppViewContent
        {...baseProps}
        currentView={{ type: 'registry', tab: 'skills' }}
      />,
    );
    expect(await screen.findByText('Registry')).toBeTruthy();
  });
});

describe('AppViewContent — Unpin from sidebar in a pinned item’s header', () => {
  const saved: AccountPreferencesPatch[] = [];
  const withPins = (
    pins: string[],
    view: Parameters<typeof AppViewContent>[0]['currentView'],
  ) => (
    <AccountPreferencesContext.Provider
      value={{
        status: 'account',
        saving: false,
        retrying: false,
        waitingForConnection: false,
        error: false,
        conflict: false,
        data: { schemaVersion: 1, values: { customizePins: pins } },
        save: (patch) => saved.push(patch),
        retry: () => {},
      }}
    >
      <AppViewContent {...baseProps} currentView={view} />
    </AccountPreferencesContext.Provider>
  );
  const unpin = () =>
    screen.queryAllByRole('button', { name: 'Unpin from sidebar' });

  test('sits in the page header of a pinned item, and unpins it', async () => {
    saved.length = 0;
    render(withPins(['providers'], { type: 'connections-models' }));
    const [button] = await screen.findAllByRole('button', {
      name: 'Unpin from sidebar',
    });
    expect(button.closest('.page__actions')).not.toBeNull();
    fireEvent.click(button);
    expect(saved).toEqual([
      { customizePinOp: { op: 'unpin', id: 'providers' } },
    ]);
    // The button leaves with the pin; focus goes to the page's own heading,
    // not to the document.
    expect(document.activeElement).toBe(
      screen.getByRole('heading', { level: 1 }),
    );
  });

  // The action is a lazy chunk, so "it is not there" cannot be checked after a
  // fixed wait: that passes whatever the code does if the chunk is slow. Each
  // case renders a second page that SHOULD carry the action (Tools, pinned) in
  // the same document and waits for that one. The chunk is shared, so by then a
  // wrongly placed action on the page under test would be on screen too, and
  // the one button left is the control's.
  const alongsideControl = async () => {
    render(withPins(['tools'], { type: 'connections-tools' }));
    await screen.findAllByRole('button', { name: 'Unpin from sidebar' });
    expect(unpin()).toHaveLength(1);
  };

  test('is not there for an item that is not pinned', async () => {
    render(withPins(['tools'], { type: 'connections-models' }));
    await screen.findByText('ProviderSettings');
    await alongsideControl();
  });

  test('is not there on a page inside a pinned item', async () => {
    render(
      withPins(['providers'], {
        type: 'connections-model-edit',
        id: 'x',
      } as never),
    );
    await alongsideControl();
  });

  test('follows the route between two pinned items, one button each time', async () => {
    const { rerender } = render(
      withPins(['providers', 'agents'], { type: 'connections-models' }),
    );
    expect(
      await screen.findAllByRole('button', { name: 'Unpin from sidebar' }),
    ).toHaveLength(1);
    rerender(withPins(['providers', 'agents'], { type: 'agents' }));
    await screen.findByTestId('agents-view');
    expect(
      await screen.findAllByRole('button', { name: 'Unpin from sidebar' }),
    ).toHaveLength(1);
    rerender(withPins(['providers', 'agents'], { type: 'settings' }));
    await screen.findByTestId('settings-view');
    expect(unpin()).toEqual([]);
  });
});
