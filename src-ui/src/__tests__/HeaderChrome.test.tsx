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

const { setLayout } = vi.hoisted(() => ({ setLayout: vi.fn() }));
vi.mock('../contexts/ProjectsContext', () => ({
  useProjects: () => ({ projects: [{ slug: 'demo', name: 'Demo Project' }] }),
}));
vi.mock('../contexts/NavigationContext', () => ({
  useNavigationActions: () => ({ setLayout }),
}));
vi.mock('@kontourai/station-sdk', () => ({
  useProjectLayoutsQuery: (slug: string) => ({
    data:
      slug === 'demo'
        ? [
            { slug: 'coding', name: 'Coding' },
            { slug: 'tasks', name: 'Tasks' },
          ]
        : [],
    refetch: vi.fn(),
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
  layoutSlug?: string;
  section?: string;
  sectionRoot?: unknown;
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

  test('a section breadcrumb with a route behind it is a keyboard link', async () => {
    breadcrumb = { section: 'Agents', sectionRoot: { type: 'agents' } };
    render(<Header onNavigate={onNavigate} />);

    const crumb = await screen.findByRole('link', { name: 'Agents' });
    expect(crumb.getAttribute('role')).toBe('link');

    fireEvent.keyDown(crumb, { key: 'Enter' });
    expect(onNavigate).toHaveBeenCalledWith({ type: 'agents' });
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

test('the header displays the project name while layout navigation retains its slug', async () => {
  breadcrumb = { projectSlug: 'demo', layoutSlug: 'tasks' };
  render(<Header onNavigate={onNavigate} />);
  expect(
    await screen.findByRole('link', { name: 'Demo Project' }),
  ).toBeTruthy();
  fireEvent.click(await screen.findByRole('button', { name: 'Switch layout' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Coding' }));
  expect(setLayout).toHaveBeenCalledWith('demo', 'coding');
});
