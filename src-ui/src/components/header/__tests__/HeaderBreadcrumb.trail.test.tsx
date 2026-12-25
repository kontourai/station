/**
 * @vitest-environment jsdom
 *
 * The top bar's trail with the page it belongs to: the frame's own heading,
 * and the line above it.
 */

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import type { NavigationView } from '../../../types';
import { PageFrame, usePageHeader } from '../../page-frame';
import { useShowsTrail } from '../../page-frame/top-bar-trail';
import HeaderBreadcrumb from '../HeaderBreadcrumb';
import { getHeaderBreadcrumb } from '../utils';

const device = vi.hoisted(() => ({ phone: false }));
vi.mock('../../../hooks/useIsMobile', () => ({
  useIsMobile: () => device.phone,
}));

const onNavigate = vi.fn();
const HEADING = {
  title: (
    <>
      <span aria-hidden="true">RN</span>
      Release notes <span>Ready</span>
    </>
  ),
  eyebrow: 'The line above',
};
function Bar({ view }: { view: NavigationView }) {
  const breadcrumb = getHeaderBreadcrumb(view);
  useShowsTrail(breadcrumb !== null);
  return (
    <nav>
      {breadcrumb && (
        <HeaderBreadcrumb breadcrumb={breadcrumb} onNavigate={onNavigate} />
      )}
    </nav>
  );
}
function Page() {
  usePageHeader(HEADING);
  return null;
}
const show = (view: NavigationView) =>
  render(
    <>
      <Bar view={view} />
      <PageFrame spec={{ title: 'Agents' }} routeIdentity={view.type}>
        <Page />
      </PageFrame>
    </>,
  );
const trail = () => screen.getByRole('navigation').textContent;

afterEach(() => {
  cleanup();
  device.phone = false;
  onNavigate.mockReset();
});

test('the bar ends with the page’s own name, without its mark or its state', () => {
  show({ type: 'agent-edit', slug: 'release-notes' });
  expect(trail()).toBe('Customize›Agents›Release notes');
  fireEvent.click(screen.getByRole('link', { name: 'Agents' }));
  expect(onNavigate).toHaveBeenCalledWith({ type: 'agents' });
  // The way is said once.
  expect(screen.queryByText('The line above')).toBeNull();
});

test('a list is the last step itself', () => {
  show({ type: 'agents' });
  expect(trail()).toBe('Customize›Agents');
});

test('a phone, and a page without a trail, keep the line above the heading', () => {
  device.phone = true;
  show({ type: 'agent-edit', slug: 'release-notes' });
  expect(screen.getByText('The line above')).toBeTruthy();
  cleanup();
  device.phone = false;
  show({ type: 'home' });
  expect(screen.getByText('The line above')).toBeTruthy();
});
