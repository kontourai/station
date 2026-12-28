/**
 * @vitest-environment jsdom
 */

import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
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
    const scrollIntoView = vi.fn();

    renderHook(() => useSectionNavigation(sections, 'models'));
    const target = document.createElement('section');
    target.id = 'section-knowledge';
    target.scrollIntoView = scrollIntoView;
    document.body.append(target);

    await waitFor(() => expect(scrollIntoView).toHaveBeenCalledOnce());
    target.remove();
  });

  test.each([
    ['its heading is in view', 768, 116, 0],
    ['it starts under the picker of a small phone', 640, 322, 0],
    ['it starts further down', 768, 900, 1],
    ['little of it would show', 640, 480, 1],
    ['it has been scrolled past', 768, -300, 1],
  ])(
    'a section opened by its address when %s',
    async (_, height, top, scrolls) => {
      vi.stubGlobal('innerHeight', height);
      window.history.replaceState(
        {},
        '',
        '/customize/knowledge?section=agents',
      );
      const target = document.createElement('section');
      target.id = 'section-agents';
      target.tabIndex = -1;
      target.style.scrollMarginTop = '88px';
      target.scrollIntoView = vi.fn();
      target.getBoundingClientRect = () => new DOMRect(0, top, 600, 400);
      document.body.append(target);
      try {
        renderHook(() => useSectionNavigation(sections, 'models'));
        await waitFor(() => expect(document.activeElement).toBe(target));
        expect(target.scrollIntoView).toHaveBeenCalledTimes(scrolls);
      } finally {
        target.remove();
        vi.unstubAllGlobals();
      }
    },
  );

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

  test('a selected-panel page can focus its section without scrolling the page', () => {
    const target = document.createElement('section');
    target.id = 'section-agents';
    target.tabIndex = -1;
    target.scrollIntoView = vi.fn();
    document.body.append(target);
    try {
      const { result } = renderHook(() =>
        useSectionNavigation(sections, 'models', { scrollOnNavigate: false }),
      );
      act(() => result.current.navigateToSection('agents'));
      expect(document.activeElement).toBe(target);
      expect(target.scrollIntoView).not.toHaveBeenCalled();
      expect(window.location.search).toBe('?keep=1&section=agents');
    } finally {
      target.remove();
    }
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
      section.scrollIntoView = vi.fn();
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
        expect(section.scrollIntoView).not.toHaveBeenCalled();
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
