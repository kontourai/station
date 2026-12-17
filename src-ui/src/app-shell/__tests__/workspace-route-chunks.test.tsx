/**
 * @vitest-environment jsdom
 *
 * A workspace route renders its body through a second lazy chunk inside the
 * route's own. The outlet requests that body together with the route, not
 * after the route's chunk has arrived and run, and only the body the route
 * renders. Each module's mock factory runs when the module is requested, so
 * the factories record the request order while the route's chunk is held.
 */

import { cleanup, render, screen } from '@testing-library/react';
import { Suspense } from 'react';
import { afterEach, describe, expect, test, vi } from 'vitest';

const { requested, releaseRoute } = vi.hoisted(() => {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  return {
    requested: [] as string[],
    releaseRoute: Object.assign(release, { held }),
  };
});

vi.mock('@kontourai/station-sdk', () => ({
  useFeaturePreviewsQuery: () => ({ data: [] }),
}));
vi.mock('../WorkspaceProjectRoute', async () => {
  requested.push('route');
  await releaseRoute.held;
  return {
    WorkspaceProjectRoute: ({ route }: { route: { type: string } }) => (
      <div data-testid="workspace-route">{route.type}</div>
    ),
  };
});
vi.mock('../ChatsRoute', () => {
  requested.push('chats');
  return { default: () => null };
});
vi.mock('../ProjectLayoutRenderer', () => {
  requested.push('layout');
  return { ProjectLayoutRenderer: () => null };
});
vi.mock('../../workspace-panes/WorkspacePaneRouteView', () => {
  requested.push('pane');
  return { WorkspacePaneRouteView: () => null };
});
vi.mock('../RouteViewBoundary', () => ({
  RouteViewBoundary: ({ children }: { children: React.ReactNode }) => (
    <Suspense fallback={<div>Loading route</div>}>{children}</Suspense>
  ),
}));

import { AppViewContent } from '../AppViewContent';

const baseProps = {
  agents: [],
  apiBase: 'http://localhost:3242',
  availableModels: [],
  onNavigate: vi.fn(),
  onShowHome: vi.fn(),
  onReturnToOutlet: vi.fn(),
  onSettingsSaved: vi.fn(),
};

describe('workspace route chunks', () => {
  afterEach(cleanup);

  test('a layout route requests its body while the route chunk is still in flight', async () => {
    render(
      <AppViewContent
        {...baseProps}
        currentView={{
          type: 'layout',
          projectSlug: 'station',
          layoutSlug: 'coding',
        }}
      />,
    );
    await vi.waitFor(() => expect(requested).toEqual(['route', 'layout']));
    expect(screen.getByText('Loading route')).toBeTruthy();
    releaseRoute();
    expect((await screen.findByTestId('workspace-route')).textContent).toBe(
      'layout',
    );
    // Only the body this route renders.
    expect(requested).not.toContain('chats');
    expect(requested).not.toContain('pane');
  });
});
