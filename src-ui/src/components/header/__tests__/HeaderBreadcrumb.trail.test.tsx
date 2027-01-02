/**
 * @vitest-environment jsdom
 *
 * The top bar's trail with the page it belongs to: the frame's own heading,
 * and the line above it.
 */

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { useMemo, useState } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import { messageFormatter, UiMessages } from '../../../i18n/UiMessages';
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

test('the name stays while a dialog hides the page behind it', () => {
  const view: NavigationView = { type: 'agent-edit', slug: 'release-notes' };
  const page = (hidden: boolean) => (
    <>
      <Bar view={view} />
      <div aria-hidden={hidden || undefined}>
        <PageFrame spec={{ title: 'Agents' }} routeIdentity={view.type}>
          <Page />
        </PageFrame>
      </div>
    </>
  );
  // The start screen hides the page before it is there, a dialog afterwards.
  const { rerender } = render(page(true));
  expect(trail()).toBe('Customize›Agents›Release notes');
  rerender(page(false));
  rerender(page(true));
  expect(trail()).toBe('Customize›Agents›Release notes');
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

/** An agent's page: its name arrives late, and can be edited in the heading. */
let setName: (name: string | null) => void;
let setEditing: (editing: boolean) => void;
function NamedPage() {
  const [name, update] = useState<string | null>(null);
  const [editing, edit] = useState(false);
  setName = update;
  setEditing = edit;
  const title = useMemo(
    () => (editing ? <input defaultValue="half ty" /> : name),
    [editing, name],
  );
  usePageHeader(useMemo(() => (title ? { title } : null), [title]));
  return null;
}
const load = (view: NavigationView, fallback: string) => (
  <>
    <Bar view={view} />
    <PageFrame spec={{ title: fallback }} routeIdentity={JSON.stringify(view)}>
      <NamedPage key={JSON.stringify(view)} />
    </PageFrame>
  </>
);

test('translates the trail once and preserves an agent’s chosen name', () => {
  render(
    <UiMessages.Provider value={messageFormatter((key) => `[${key}]`, false)}>
      {load({ type: 'agent-edit', slug: 'a' }, 'Agents')}
    </UiMessages.Provider>,
  );
  expect(trail()).toBe('[Customize]›[Agents]');
  act(() => setName('Release notes'));
  expect(trail()).toBe('[Customize]›[Agents]›Release notes');
});

test('a page that is still loading shows neither the last page’s name nor its own twice', () => {
  const { rerender } = render(
    load({ type: 'agent-edit', slug: 'a' }, 'Agents'),
  );
  act(() => setName('Release notes'));
  expect(trail()).toBe('Customize›Agents›Release notes');

  rerender(load({ type: 'agent-edit', slug: 'b' }, 'Agents'));
  expect(trail()).toBe('Customize›Agents');
  act(() => setName('Reviewer'));
  expect(trail()).toBe('Customize›Agents›Reviewer');

  rerender(load({ type: 'automation', name: 'digest' }, 'Automations'));
  expect(trail()).toBe('Automations');
});

test('renaming keeps the old name while it is typed and shows the new one at once', async () => {
  render(load({ type: 'agent-edit', slug: 'a' }, 'Agents'));
  act(() => setName('Release notes'));
  act(() => setEditing(true));
  expect(trail()).toBe('Customize›Agents›Release notes');
  act(() => {
    setName('Weekly notes');
    setEditing(false);
  });
  await waitFor(() => expect(trail()).toBe('Customize›Agents›Weekly notes'));
});
