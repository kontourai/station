/**
 * @vitest-environment jsdom
 */

import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, test, vi } from 'vitest';

const goHome = vi.fn();
const onNavigate = vi.fn();

vi.mock('../contexts/AgentsContext', () => ({
  useAgents: () => [],
}));

vi.mock('../components/header/HeaderActions', () => ({
  HeaderActions: () => null,
}));

const listLoaded = vi.hoisted(() => ({ value: true }));
vi.mock('../contexts/ProjectsContext', () => ({
  useProjects: () => ({
    projects: listLoaded.value ? [{ slug: 'demo', name: 'Demo Project' }] : [],
    isConfirmedLoaded: listLoaded.value,
  }),
}));

vi.mock('@kontourai/station-sdk/workspace-pane', async (original) => ({
  ...(await original<typeof import('@kontourai/station-sdk/workspace-pane')>()),
  useProjectWorkspacePanesQuery: () => ({
    data: { descriptors: [{ id: 'pane-1', name: 'Release board' }] },
  }),
}));

let productName = 'Station';

const phone = vi.hoisted(() => ({ value: false }));
vi.mock('../hooks/useIsMobile', () => ({ useIsMobile: () => phone.value }));

vi.mock('../platform/PlatformProfileContext', () => ({
  usePlatformProfile: () => ({ productName }),
}));

let breadcrumb: {
  projectSlug?: string;
  paneDescriptorId?: string;
  section?: string;
  view?: unknown;
} | null = null;

vi.mock('../components/header/useHeaderViewModel', () => ({
  useHeaderViewModel: () => ({
    breadcrumb,
    closeHelp: vi.fn(),
    closeNotifications: vi.fn(),
    closeOverflow: vi.fn(),
    goHome,
    openConnectionModal: vi.fn(),
    openProfile: vi.fn(),
    showHelp: false,
    showNotifications: false,
    showOverflow: false,
    openHelp: vi.fn(),
    toggleNotifications: vi.fn(),
    toggleOverflow: vi.fn(),
    userInitials: 'BA',
  }),
}));

import { Header } from '../components/header/Header';
import { getHeaderBreadcrumb } from '../components/header/utils';
import { MOBILE_NAVIGATION_RETURN_KEY } from '../hooks/sectionFocusIntent';

/**
 * Coverage gap closed: nothing asserted the header's
 * home/breadcrumb roles or that the decorative logo stays out of the tab
 * order (both logo and wordmark are visible at the mobile breakpoint — two
 * tab stops for one destination).
 */
describe('the menu button is where the phone drawer launchers return focus', () => {
  test('on a phone it names itself as the return control; on a desktop it does not', () => {
    breadcrumb = null;
    phone.value = true;
    const { unmount } = render(<Header onNavigate={onNavigate} />);
    expect(
      document
        .querySelector('.app-toolbar__sidebar-toggle')
        ?.getAttribute('data-return-key'),
    ).toBe(MOBILE_NAVIGATION_RETURN_KEY);
    unmount();
    phone.value = false;
    render(<Header onNavigate={onNavigate} />);
    expect(
      document
        .querySelector('.app-toolbar__sidebar-toggle')
        ?.hasAttribute('data-return-key'),
    ).toBe(false);
  });
});

describe('Header chrome accessibility', () => {
  test('exactly one home control: the logo is the labelled link, the wordmark is not a tab stop', () => {
    breadcrumb = null;
    productName = 'Station';
    render(<Header onNavigate={onNavigate} />);

    // The wordmark can wrap out of view on a narrow row (a hidden tab stop
    // would be invisible focus), so the logo - always visible - is the link.
    const home = screen.getByRole('link', { name: 'Station home' });
    expect(home).toBe(document.querySelector('.app-toolbar__logo'));
    expect(screen.getAllByRole('link', { name: /home$/ })).toHaveLength(1);

    const brand = document.querySelector('.app-toolbar__brand') as HTMLElement;
    expect(brand.textContent).toBe('Station');
    expect(brand.getAttribute('aria-hidden')).toBe('true');
    expect(brand.getAttribute('role')).toBeNull();
    expect(brand.getAttribute('tabindex')).toBeNull();

    fireEvent.keyDown(home, { key: 'Enter' });
    expect(goHome).toHaveBeenCalledTimes(1);

    // Space over a link must keep scrolling the page, not navigate.
    fireEvent.keyDown(home, { key: ' ' });
    fireEvent.keyUp(home, { key: ' ' });
    expect(goHome).toHaveBeenCalledTimes(1);
  });

  test.each([
    ['Stable', 'Station'],
    ['Beta', 'Station Beta'],
    ['Nightly', 'Station Nightly'],
    ['Dev', 'Station Dev (header-worktree)'],
  ])(
    'uses the local %s package identity for the home label',
    (_channel, name) => {
      breadcrumb = null;
      productName = name;
      render(<Header onNavigate={onNavigate} />);

      expect(screen.getByRole('link', { name: `${name} home` })).toBe(
        document.querySelector('.app-toolbar__logo'),
      );
      expect(document.querySelector('.app-toolbar__brand')?.textContent).toBe(
        name,
      );
    },
  );

  test('every breadcrumb with a route behind it is a keyboard link', async () => {
    // What the app hands to the bar for an agent whose name isn't known yet.
    breadcrumb = getHeaderBreadcrumb({ type: 'agent-edit', slug: 'a1' });
    render(<Header onNavigate={onNavigate} />);

    const agents = await screen.findByRole('link', { name: 'Agents' });
    fireEvent.keyDown(agents, { key: 'Enter' });
    expect(onNavigate).toHaveBeenLastCalledWith({ type: 'agents' });

    const section = screen.getByRole('link', { name: 'Customize' });
    fireEvent.keyDown(section, { key: 'Enter' });
    expect(onNavigate).toHaveBeenLastCalledWith({ type: 'customize' });
  });

  test('a section breadcrumb with NO route is plain text — no role, no tab stop', async () => {
    breadcrumb = { section: 'Settings' };
    render(<Header onNavigate={onNavigate} />);

    const crumb = await screen.findByText('Settings', {
      selector: '.app-toolbar__breadcrumb-link',
    });
    expect(crumb.getAttribute('role')).toBeNull();
    expect(crumb.getAttribute('tabindex')).toBeNull();
  });
});

test('the header names the Project and opens its Overview by slug', async () => {
  breadcrumb = { projectSlug: 'demo' };
  render(<Header onNavigate={onNavigate} />);
  fireEvent.click(await screen.findByRole('link', { name: 'Demo Project' }));
  expect(onNavigate).toHaveBeenLastCalledWith({
    type: 'project',
    slug: 'demo',
  });
});

test('a Project that is not in the list has neither its slug nor an empty link in the bar', async () => {
  breadcrumb = { projectSlug: 'demo' };
  const { container, rerender } = render(<Header onNavigate={onNavigate} />);
  await screen.findByRole('link', { name: 'Demo Project' });
  breadcrumb = { projectSlug: 'unknown-fixture' };
  rerender(<Header onNavigate={onNavigate} />);
  expect(container.querySelector('.app-toolbar__breadcrumb')).toBeNull();
  expect(container.textContent).not.toContain('unknown-fixture');
});

test('a pane in a Project that is not in the list shows only its own name', async () => {
  breadcrumb = { projectSlug: 'unknown-fixture', paneDescriptorId: 'pane-1' };
  const { container } = render(<Header onNavigate={onNavigate} />);
  await screen.findByText('Release board');
  const trail = container.querySelector('.app-toolbar__breadcrumb');
  // No slug, no empty link and no separator before it.
  expect(trail?.textContent).toBe('Release board');
  expect(trail?.querySelector('[role="link"]')).toBeNull();
});

test('until the list answers, the bar keeps the name’s place without showing the slug', async () => {
  listLoaded.value = false;
  try {
    breadcrumb = { projectSlug: 'demo' };
    const { container, rerender } = render(<Header onNavigate={onNavigate} />);
    const trail = container.querySelector<HTMLElement>(
      '.app-toolbar__breadcrumb',
    );
    expect(trail?.style.visibility).toBe('hidden');
    expect(screen.queryByRole('link', { name: 'demo' })).toBeNull();
    listLoaded.value = true;
    rerender(<Header onNavigate={onNavigate} />);
    await screen.findByRole('link', { name: 'Demo Project' });
    expect(trail?.style.visibility).toBe('');
  } finally {
    listLoaded.value = true;
  }
});
