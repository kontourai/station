/**
 * @vitest-environment jsdom
 *
 * SH-11: closing New project returns to the page it was opened from, and falls
 * back to the outlet only when there is no earlier page.
 */
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { Suspense, useState } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { ProjectAdminRoute } from '../app-shell/ProjectAdminRoute';
import { navigationStore } from '../contexts/navigation-store';
import { forgetOpener, rememberOpener } from '../hooks/sectionFocusIntent';

vi.mock('../components/modals/NewProjectModal', () => ({
  NewProjectModal: ({ onClose }: { onClose: () => void }) => (
    <button type="button" onClick={onClose}>
      Close new project
    </button>
  ),
}));

beforeEach(() => {
  window.history.replaceState(null, '', '/');
});
afterEach(() => {
  cleanup();
  forgetOpener();
});

async function closeNewProject(onReturnToOutlet = vi.fn()) {
  render(
    <Suspense fallback={null}>
      <ProjectAdminRoute
        route={{ type: 'project-new' }}
        onReturnToOutlet={onReturnToOutlet}
      />
    </Suspense>,
  );
  fireEvent.click(
    await screen.findByRole('button', { name: 'Close new project' }),
  );
  return onReturnToOutlet;
}

/**
 * New Project, opened from a card on Home (a phone has no sidebar to open it
 * from): the card leaves the page with Home, so closing the route has to find
 * the card again where Home draws it, rather than let focus fall to a landmark.
 */
function HomeAndRoute() {
  const [route, setRoute] = useState<'home' | 'new'>('home');
  return route === 'home' ? (
    <main>
      <button type="button">Chats</button>
      <button
        type="button"
        data-return-key="home-new-project"
        onClick={() => {
          // As the Home card does when it is pressed.
          rememberOpener('home-new-project');
          setRoute('new');
        }}
      >
        New Project
      </button>
    </main>
  ) : (
    <Suspense fallback={null}>
      <ProjectAdminRoute
        route={{ type: 'project-new' }}
        onReturnToOutlet={() => setRoute('home')}
      />
    </Suspense>
  );
}

describe('closing New project, opened from a Home card', () => {
  test('focus returns to the Home card that opened it', async () => {
    window.history.replaceState(null, '', '/projects/new');
    const adjacent = vi
      .spyOn(navigationStore, 'adjacentLocation')
      .mockReturnValue(null);
    render(<HomeAndRoute />);
    const card = screen.getByRole('button', { name: 'New Project' });
    card.focus();
    fireEvent.click(card);
    fireEvent.click(
      await screen.findByRole('button', { name: 'Close new project' }),
    );

    const back = await screen.findByRole('button', { name: 'New Project' });
    // A different node: Home drew the card again.
    expect(back).not.toBe(card);
    await waitFor(() => expect(document.activeElement).toBe(back));
    adjacent.mockRestore();
  });

  test('a launcher that does not name itself leaves focus alone', async () => {
    window.history.replaceState(null, '', '/projects/new');
    const adjacent = vi
      .spyOn(navigationStore, 'adjacentLocation')
      .mockReturnValue(null);
    render(
      <Suspense fallback={null}>
        <ProjectAdminRoute
          route={{ type: 'project-new' }}
          onReturnToOutlet={vi.fn()}
        />
      </Suspense>,
    );
    fireEvent.click(
      await screen.findByRole('button', { name: 'Close new project' }),
    );
    await new Promise((resolve) => requestAnimationFrame(resolve));
    expect(document.activeElement).toBe(document.body);
    adjacent.mockRestore();
  });
});

describe('closing New project', () => {
  test('returns to the page it was opened from, with its query', async () => {
    navigationStore.navigate('/automations?view=runs');
    navigationStore.navigate('/projects/new');
    expect(window.location.pathname).toBe('/projects/new');

    const onReturnToOutlet = await closeNewProject();

    await waitFor(() => expect(window.location.pathname).toBe('/automations'));
    expect(window.location.search).toBe('?view=runs');
    expect(onReturnToOutlet).not.toHaveBeenCalled();
  });

  test('browser Back from the page it returned to does not reopen the form', async () => {
    navigationStore.navigate('/home-before');
    navigationStore.navigate('/automations');
    navigationStore.navigate('/projects/new');

    await closeNewProject();
    await waitFor(() => expect(window.location.pathname).toBe('/automations'));

    window.history.back();
    await waitFor(() => expect(window.location.pathname).toBe('/home-before'));
    expect(window.location.pathname).not.toBe('/projects/new');
  });

  test('opened directly, with no earlier page, it returns to the outlet', async () => {
    window.history.replaceState(null, '', '/projects/new');
    // A store that has seen only this entry has no page to go back to.
    const adjacent = vi
      .spyOn(navigationStore, 'adjacentLocation')
      .mockReturnValue(null);

    const onReturnToOutlet = await closeNewProject();

    expect(onReturnToOutlet).toHaveBeenCalledTimes(1);
    adjacent.mockRestore();
  });
});
