/**
 * @vitest-environment jsdom
 */

import { act, fireEvent, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';

// The shell's container, as a number.
const shell = vi.hoisted(() => {
  const kept = new Map<string, number>();
  const pageScroll = {
    at: 0,
    traversed: false,
    openAt: vi.fn((top: number) => {
      pageScroll.at = top;
    }),
    keep: (page: string) => void kept.set(page, pageScroll.at),
    kept: (page: string) => kept.get(page) ?? 0,
  };
  return pageScroll;
});
vi.mock('../app-shell/useScrollRestoration', () => ({ pageScroll: shell }));
vi.mock('../lib/page-presses', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/page-presses')>()),
  arrivedByTraversal: () => shell.traversed,
}));

import { useSectionNavigation } from '../hooks/useSectionNavigation';

const sections = ['models', 'agents', 'knowledge'] as const;

describe('useSectionNavigation', () => {
  beforeEach(() => {
    window.history.replaceState({}, '', '/customize/knowledge?keep=1');
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      callback(0);
      return 1;
    });
  });

  test('accepts a supported query on initial load', () => {
    window.history.replaceState(
      {},
      '',
      '/customize/knowledge?keep=1&section=agents',
    );

    const { result } = renderHook(() =>
      useSectionNavigation(sections, 'models'),
    );

    expect(result.current.activeSection).toBe('agents');
  });

  test.each([
    ['none', '', 'models', false],
    ['a supported one', '?section=agents', 'agents', true],
    ['an alias', '?section=people', 'agents', true],
    ['a retired one', '?section=overview', 'models', false],
  ])(
    'knows on the first render whether the address names a section: %s',
    (_name, search, active, named) => {
      window.history.replaceState({}, '', `/customize/knowledge${search}`);
      const renders: [string, boolean][] = [];
      renderHook(() => {
        const { activeSection, hasSection } = useSectionNavigation(
          sections,
          'models',
          { sectionAliases: { people: 'agents' } },
        );
        renders.push([activeSection, hasSection]);
      });
      for (const render of renders) expect(render).toEqual([active, named]);
    },
  );

  test('reveals a deep-linked section that renders after the hook mounts', async () => {
    window.history.replaceState(
      {},
      '',
      '/customize/knowledge?section=knowledge',
    );
    shell.openAt.mockClear();

    renderHook(() => useSectionNavigation(sections, 'models'));
    const target = document.createElement('section');
    target.id = 'section-knowledge';
    target.tabIndex = -1;
    document.body.append(target);

    await waitFor(() => expect(document.activeElement).toBe(target));
    expect(shell.openAt.mock.calls).toEqual([[0]]);
    target.remove();
  });

  test.each(['key', 'pointer', 'field link'])(
    'a late section yields to a newer %s action',
    async (action) => {
      window.history.replaceState({}, '', '/settings?view=appearance');
      const field = document.createElement('input');
      const section = document.createElement('section');
      section.id = 'section-appearance';
      section.tabIndex = -1;
      document.body.append(field);
      try {
        shell.openAt.mockClear();
        renderHook(() =>
          useSectionNavigation(['appearance'], 'appearance', {
            queryKey: 'view',
          }),
        );
        field.focus();
        if (action === 'field link') {
          act(() => {
            window.history.pushState(
              {},
              '',
              '/settings?view=appearance&highlight=theme',
            );
            window.dispatchEvent(new PopStateEvent('popstate'));
          });
        } else if (action === 'pointer') fireEvent.pointerDown(field);
        else fireEvent.keyDown(field, { key: 'a' });

        await act(async () => {
          document.body.append(section);
        });
        expect(document.activeElement).toBe(field);
        expect(shell.openAt).not.toHaveBeenCalled();
      } finally {
        field.remove();
        section.remove();
      }
    },
  );

  test('Back restores the previous page after a field link took focus', async () => {
    window.history.replaceState({}, '', '/settings?view=general');
    const general = document.createElement('section');
    general.id = 'section-general';
    general.tabIndex = -1;
    const field = document.createElement('input');
    document.body.append(general, field);
    try {
      const { result } = renderHook(() =>
        useSectionNavigation(['general', 'appearance'], 'general', {
          queryKey: 'view',
        }),
      );
      expect(document.activeElement).toBe(general);
      shell.at = 310;
      act(() => {
        window.history.pushState(
          {},
          '',
          '/settings?view=appearance&highlight=theme',
        );
        window.dispatchEvent(new PopStateEvent('popstate'));
      });
      expect(result.current.activeSection).toBe('appearance');
      expect(shell.at).toBe(0);
      field.focus();
      act(() => window.history.back());
      await waitFor(() => expect(result.current.activeSection).toBe('general'));
      expect(document.activeElement).toBe(general);
      expect(shell.at).toBe(310);
    } finally {
      general.remove();
      field.remove();
      shell.at = 0;
    }
  });

  test('a page opens at its top, by its address and from the menu', async () => {
    window.history.replaceState({}, '', '/customize/knowledge?section=agents');
    const pages = ['agents', 'knowledge'].map((id) => {
      const target = document.createElement('section');
      target.id = `section-${id}`;
      target.tabIndex = -1;
      document.body.append(target);
      return target;
    });
    shell.openAt.mockClear();
    try {
      const { result } = renderHook(() =>
        useSectionNavigation(sections, 'models'),
      );
      await waitFor(() => expect(document.activeElement).toBe(pages[0]));
      expect(shell.openAt.mock.calls).toEqual([[0]]);
      act(() => result.current.navigateToSection('knowledge'));
      await waitFor(() => expect(document.activeElement).toBe(pages[1]));
      expect(shell.openAt.mock.calls).toEqual([[0], [0]]);
    } finally {
      for (const page of pages) page.remove();
    }
  });

  test('Back brings a person to where they were on the page before', async () => {
    window.history.replaceState({}, '', '/customize/knowledge?section=agents');
    const pages = ['agents', 'knowledge'].map((id) => {
      const target = document.createElement('section');
      target.id = `section-${id}`;
      target.tabIndex = -1;
      document.body.append(target);
      return target;
    });
    try {
      const { result, unmount } = renderHook(() =>
        useSectionNavigation(sections, 'models'),
      );
      shell.at = 700;
      act(() => result.current.navigateToSection('knowledge'));
      expect(shell.at).toBe(0);
      shell.at = 90;
      act(() => window.history.back());
      await waitFor(() => expect(document.activeElement).toBe(pages[0]));
      expect(shell.at).toBe(700);
      act(() => window.history.forward());
      await waitFor(() => expect(document.activeElement).toBe(pages[1]));
      expect(shell.at).toBe(90);
      unmount();

      // Coming back from another route, the shell restores the place itself.
      shell.openAt.mockClear();
      shell.traversed = true;
      renderHook(() => useSectionNavigation(sections, 'models'));
      expect(shell.openAt).not.toHaveBeenCalled();
    } finally {
      shell.traversed = false;
      shell.at = 0;
      for (const page of pages) page.remove();
    }
  });

  test('the page list opens at its top, and Back returns to its place', async () => {
    window.history.replaceState({}, '', '/customize/knowledge');
    shell.openAt.mockClear();
    const target = document.createElement('section');
    target.id = 'section-knowledge';
    target.tabIndex = -1;
    document.body.append(target);
    try {
      const { result, unmount } = renderHook(() =>
        useSectionNavigation(sections, 'models'),
      );
      expect(shell.openAt.mock.calls).toEqual([[0]]);
      shell.at = 240;
      act(() => result.current.navigateToSection('knowledge'));
      // The section opens only once its target exists. Leave the list's
      // offset before checking that Back actually restores it.
      expect(result.current.hasSection).toBe(true);
      expect(document.activeElement).toBe(target);
      expect(shell.at).toBe(0);

      act(() => window.history.back());
      await waitFor(() => {
        expect(window.location.search).toBe('');
        expect(result.current.hasSection).toBe(false);
        expect(shell.at).toBe(240);
      });
      unmount();
    } finally {
      target.remove();
      shell.at = 0;
    }
  });

  test('a link to one field leaves the scrolling to that field', async () => {
    window.history.replaceState(
      {},
      '',
      '/customize/knowledge?section=agents&highlight=one-field',
    );
    const target = document.createElement('section');
    target.id = 'section-agents';
    target.tabIndex = -1;
    document.body.append(target);
    shell.openAt.mockClear();
    try {
      renderHook(() => useSectionNavigation(sections, 'models'));
      // At once, so an old place cannot arrive after the field is in view.
      expect(shell.openAt.mock.calls).toEqual([[0]]);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(shell.openAt.mock.calls).toEqual([[0]]);
      expect(document.activeElement).not.toBe(target);
    } finally {
      target.remove();
    }
  });

  test('removes an invalid section without dropping unrelated query state', async () => {
    window.history.replaceState(
      {},
      '',
      '/customize/knowledge?keep=1&section=unknown',
    );

    const { result } = renderHook(() =>
      useSectionNavigation(sections, 'models'),
    );

    await waitFor(() => expect(window.location.search).toBe('?keep=1'));
    expect(result.current.activeSection).toBe('models');
  });

  test('pushes a shareable URL and preserves other query parameters', () => {
    const { result } = renderHook(() =>
      useSectionNavigation(sections, 'models'),
    );

    act(() => result.current.navigateToSection('knowledge'));

    expect(result.current.activeSection).toBe('knowledge');
    expect(window.location.search).toBe('?keep=1&section=knowledge');
    expect(result.current.hrefForSection('agents')).toBe(
      '/customize/knowledge?keep=1&section=agents',
    );
  });

  test('restores generic in-app section focus and cancels the prior focus work', () => {
    const first = document.createElement('section');
    first.id = 'section-models';
    first.tabIndex = -1;
    const second = document.createElement('section');
    second.id = 'section-agents';
    second.tabIndex = -1;
    document.body.append(first, second);
    const firstFocus = vi.spyOn(first, 'focus');
    const secondFocus = vi.spyOn(second, 'focus');
    const { result } = renderHook(() =>
      useSectionNavigation(sections, 'models'),
    );

    act(() => result.current.navigateToSection('models'));
    act(() => result.current.navigateToSection('agents'));

    expect(firstFocus).toHaveBeenCalled();
    expect(secondFocus).toHaveBeenCalled();
    first.remove();
    second.remove();
  });

  test('leaves the destination section intact when navigating away from Settings', () => {
    window.history.replaceState({}, '', '/settings?view=appearance');
    renderHook(() =>
      useSectionNavigation(['appearance'], 'appearance', {
        queryKey: 'view',
        legacyQueryKey: 'section',
      }),
    );
    act(() => {
      window.history.pushState({}, '', '/appearance?section=accent');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(window.location.search).toBe('?section=accent');
  });

  test('tracks browser back and forward popstate changes', () => {
    const { result } = renderHook(() =>
      useSectionNavigation(sections, 'models'),
    );

    act(() => {
      window.history.pushState(
        {},
        '',
        '/customize/knowledge?keep=1&section=agents',
      );
      window.dispatchEvent(new PopStateEvent('popstate'));
    });

    expect(result.current.activeSection).toBe('agents');
  });

  test('supports a view query while preserving legacy section deep links', () => {
    window.history.replaceState({}, '', '/settings?keep=1&section=knowledge');
    const settingsViews = ['overview', 'appearance', 'knowledge'] as const;
    const { result } = renderHook(() =>
      useSectionNavigation(settingsViews, 'overview', {
        queryKey: 'view',
        legacyQueryKey: 'section',
      }),
    );

    expect(result.current.activeSection).toBe('knowledge');
    expect(window.location.search).toBe('?keep=1&view=knowledge');
    act(() => result.current.navigateToSection('appearance'));
    expect(window.location.search).toBe('?keep=1&view=appearance');
    expect(result.current.hrefForSection('overview')).toBe(
      '/settings?keep=1&view=overview',
    );
  });

  test.each(['aria-modal', 'native-startup'])(
    'section navigation preserves focus owned by a %s dialog',
    (kind) => {
      window.history.replaceState(
        {},
        '',
        '/customize/knowledge?section=knowledge',
      );
      const section = document.createElement('section');
      section.id = 'section-knowledge';
      section.tabIndex = -1;
      shell.openAt.mockClear();
      const modal = document.createElement(
        kind === 'native-startup' ? 'dialog' : 'div',
      );
      if (kind === 'native-startup') modal.setAttribute('open', '');
      else {
        modal.setAttribute('role', 'dialog');
        modal.setAttribute('aria-modal', 'true');
      }
      const choice = document.createElement('input');
      choice.type = 'radio';
      choice.checked = true;
      modal.append(choice);
      document.body.append(section, modal);
      choice.focus();
      try {
        const { result } = renderHook(() =>
          useSectionNavigation(sections, 'models'),
        );
        expect(result.current.activeSection).toBe('knowledge');
        expect(document.activeElement).toBe(choice);
        expect(shell.openAt).not.toHaveBeenCalled();
      } finally {
        section.remove();
        modal.remove();
      }
    },
  );

  test('does not let section focus race a catalog leaf highlight', () => {
    window.history.replaceState(
      {},
      '',
      '/settings?view=appearance&highlight=theme',
    );
    const target = document.createElement('section');
    target.id = 'section-appearance';
    target.tabIndex = -1;
    document.body.append(target);
    const focus = vi.spyOn(target, 'focus');

    renderHook(() =>
      useSectionNavigation(['overview', 'appearance'], 'overview', {
        queryKey: 'view',
        legacyQueryKey: 'section',
      }),
    );

    expect(focus).not.toHaveBeenCalled();
    target.remove();
  });
});
