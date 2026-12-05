/**
 * @vitest-environment jsdom
 */

import { act, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

/**
 * The Agents chunk, held open until the test lets it arrive — the deferred
 * lazy import that makes "cold" and "warm" two states of the same route rather
 * than two different fixtures. The FIRST render of `agents` suspends on
 * this promise; every later one resolves synchronously from React's own lazy
 * cache, which is exactly what a warm transition is in the running app.
 *
 * It was the Review chunk until #2065 retired that route; any lazily-imported
 * split-pane destination serves, and Agents is one.
 */
const agentsChunk = vi.hoisted(() => {
  let release!: () => void;
  const arrived = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { arrived, release: () => release() };
});

vi.mock('../../views/AgentsView', async () => {
  await agentsChunk.arrived;
  return {
    AgentsView: () => <div>Agents detail</div>,
  };
});

vi.mock('../../views/apps/AppsView', () => ({
  AppsView: () => <div>Installed apps list</div>,
}));

/** Guidance's chunk, held open the same way, for the tab-shape case. */
const guidanceChunk = vi.hoisted(() => {
  let release!: () => void;
  const arrived = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { arrived, release: () => release() };
});

vi.mock('../../views/GuidanceView', async () => {
  await guidanceChunk.arrived;
  return { GuidanceView: () => <div>Slash commands list</div> };
});

/**
 * A Customize item and a page outside Customize, each held open the same way,
 * for the moves across the Customize boundary and between two items.
 */
const knowledgeChunk = vi.hoisted(() => {
  let release!: () => void;
  const arrived = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { arrived, release: () => release() };
});

vi.mock('../../views/KnowledgeConnectionView', async () => {
  await knowledgeChunk.arrived;
  return { KnowledgeConnectionView: () => <div>Knowledge sources</div> };
});

const scheduleChunk = vi.hoisted(() => {
  let release!: () => void;
  const arrived = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { arrived, release: () => release() };
});

vi.mock('../../views/ScheduleView', async () => {
  await scheduleChunk.arrived;
  return { ScheduleView: () => <div>Automations list</div> };
});

/** A Customize item whose chunk is already there: the page being left. */
vi.mock('../../views/IntegrationsView', () => ({
  IntegrationsView: () => <div>Tool servers list</div>,
}));

/** The item frame's own data is not what these cases are about. */
vi.mock('../../views/CustomizeSectionFrame', () => ({
  CustomizeSectionFrame: ({ children }: { children: ReactNode }) => (
    <>{children}</>
  ),
}));

vi.mock('@kontourai/station-connect', () => ({
  useConnections: () => ({ activeConnection: null }),
}));

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { splitPaneStorageKey } from '../../components/split-pane-metrics';
import { DEGRADED_QUERY_TIMEOUT_MS } from '../../hooks/useDegradedQueryState';
import type { NavigationView } from '../../types';
import { GUIDANCE_TAB_MEMORY_KEY } from '../../views/guidance-tab';
import { AppViewContent } from '../AppViewContent';
import { resolvePageFrame } from '../page-frame-registry';
import { RoutePendingSkeleton } from '../RoutePendingSkeleton';
import { routePendingShape } from '../route-pending-shape';
import { routeTransitionStore } from '../route-transition-store';

const baseProps = {
  agents: [],
  apiBase: 'http://localhost:3242',
  availableModels: [],
  onNavigate: vi.fn(),
  onShowHome: vi.fn(),
  onReturnToOutlet: vi.fn(),
  onSettingsSaved: vi.fn(),
};

/**
 * The text a user can actually read.
 *
 * React does not unmount the previous route when an update suspends — it keeps
 * that subtree committed and hides it with an inline `display: none`. A plain
 * `textContent` (or Testing Library's `getByText`) therefore finds the
 * departing page's copy whether or not it is on screen, which is the one thing
 * archive#3660 is about. This walk skips what React hid, so an assertion against it
 * is an assertion about the screen.
 */
function visibleText(root: HTMLElement): string {
  const parts: string[] = [];
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      parts.push(node.textContent ?? '');
      return;
    }
    if (!(node instanceof HTMLElement)) return;
    if (node.style.display === 'none' || node.hidden) return;
    for (const child of Array.from(node.childNodes)) walk(child);
  };
  walk(root);
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

/** The shape for `view` on a desktop viewport, which is jsdom's default. */
function shapeOf(view: NavigationView, isMobile = false) {
  return routePendingShape(view, resolvePageFrame(view), isMobile);
}

/**
 * jsdom ships no `matchMedia`, and `useIsMobile` reads "not mobile" when it is
 * absent — so the desktop cases need no mock and the mobile ones need this.
 */
function mockViewportIsMobile(matches: boolean) {
  window.matchMedia = ((query: string) => ({
    matches,
    media: query,
    onchange: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

describe('routePendingShape — read off the destination’s own frame', () => {
  afterEach(() => {
    sessionStorage.clear();
    localStorage.clear();
    // Restoring jsdom's own absence of matchMedia, hence delete.
    delete (window as { matchMedia?: unknown }).matchMedia;
  });

  test('a split-pane route’s placeholder is a split pane', () => {
    // Asserted through the REAL route table, not a hand-written spec: the
    // claim is about what Plugins and Agents are declared to be.
    expect(shapeOf({ type: 'apps', tab: 'library' })).toBe('split-pane');
    expect(shapeOf({ type: 'agents' })).toBe('split-pane');
    expect(shapeOf({ type: 'task', taskId: 't1' })).toBe('split-pane');
  });

  test('a single-column route’s placeholder is a region', () => {
    expect(shapeOf({ type: 'settings' })).toBe('region');
    expect(shapeOf({ type: 'schedule' })).toBe('region');
    // `fill` without `flush`: a board owns its height but is not a list rail
    // beside a detail pane.
    expect(shapeOf({ type: 'registry' })).toBe('region');
  });

  test('a route with no frame has no declared shape to hold', () => {
    expect(shapeOf({ type: 'home' })).toBe('unshaped');
  });

  describe('Guidance — one frame, three tabs, two layouts', () => {
    test('the Commands tab is a region, from the URL', () => {
      // `guidance` always carries the shared SPLIT_PANE spec, and Skills is a
      // split pane — but Commands renders a single-column PageRow list, so the
      // spec alone classifies part of the route wrongly.
      expect(shapeOf({ type: 'guidance', tab: 'commands' })).toBe('region');
      expect(shapeOf({ type: 'guidance', tab: 'skills' })).toBe('split-pane');
    });

    test('and from the session memory when the URL does not say', () => {
      // The same memory `GuidanceView` opens on. A placeholder that ignored it
      // would draw a rail for a user whose remembered tab is Commands.
      sessionStorage.setItem(GUIDANCE_TAB_MEMORY_KEY, 'commands');
      expect(shapeOf({ type: 'guidance' })).toBe('region');
      // A retired tab an older build could have left behind reads as the
      // default, which is a split pane.
      sessionStorage.setItem(GUIDANCE_TAB_MEMORY_KEY, 'playbooks');
      expect(shapeOf({ type: 'guidance' })).toBe('split-pane');
      sessionStorage.clear();
      expect(shapeOf({ type: 'guidance' })).toBe('split-pane');
    });

    test('the URL wins over the memory, as it does in the view', () => {
      sessionStorage.setItem(GUIDANCE_TAB_MEMORY_KEY, 'commands');
      expect(shapeOf({ type: 'guidance', tab: 'skills' })).toBe('split-pane');
    });
  });

  describe('below the mobile breakpoint a split pane shows one side', () => {
    test('a route that names a record opens on its detail', () => {
      // `SplitPaneLayout` picks the detail from `selectedId`, so an editor
      // route arrives as a full-width sheet, not as a list.
      expect(shapeOf({ type: 'agent-edit', slug: 'a' }, true)).toBe(
        'detail-sheet',
      );
      expect(shapeOf({ type: 'agent-new' }, true)).toBe('detail-sheet');
      expect(shapeOf({ type: 'connections-tool-edit', id: 't' }, true)).toBe(
        'detail-sheet',
      );
      expect(shapeOf({ type: 'guidance', selectedId: 'skill-a' }, true)).toBe(
        'detail-sheet',
      );
    });

    test('a route that names none opens on its list', () => {
      expect(shapeOf({ type: 'agents' }, true)).toBe('split-pane');
      expect(shapeOf({ type: 'apps', tab: 'library' }, true)).toBe(
        'split-pane',
      );
    });

    test('the Providers list and a provider are pages of their own at both widths', () => {
      // Neither has a rail to hold a place for: a provider's page replaced the
      // list-and-editor split pane.
      expect(shapeOf({ type: 'connections-models' })).toBe('region');
      expect(shapeOf({ type: 'connections-models' }, true)).toBe('region');
      expect(shapeOf({ type: 'connections-model-edit', id: 'p' })).toBe(
        'region',
      );
      expect(shapeOf({ type: 'connections-model-edit', id: 'p' }, true)).toBe(
        'region',
      );
    });

    test('the Engines list and an engine are pages of their own at both widths', () => {
      // Engines is grouped by what can run now and an engine's page sits under
      // it: neither keeps a list beside it, so neither draws a rail — and a
      // pane collapse left behind by the old split pane must not turn the
      // placeholder into a detail sheet.
      localStorage.setItem(
        splitPaneStorageKey('connections-agent-apps'),
        JSON.stringify({ width: 280, collapsed: true }),
      );
      for (const isMobile of [false, true]) {
        expect(shapeOf({ type: 'connections-engines' }, isMobile)).toBe(
          'region',
        );
        expect(
          shapeOf({ type: 'connections-engine-edit', id: 'e' }, isMobile),
        ).toBe('region');
        expect(
          shapeOf({ type: 'connections-engine-edit', id: 'new' }, isMobile),
        ).toBe('region');
      }
    });

    test('the same routes on a desktop viewport keep both panes', () => {
      // The discriminating half: without this, "always detail-sheet" would
      // pass every assertion above.
      expect(shapeOf({ type: 'agent-edit', slug: 'a' })).toBe('split-pane');
      expect(shapeOf({ type: 'guidance', selectedId: 'skill-a' })).toBe(
        'split-pane',
      );
    });
  });

  describe('a pane that was left collapsed comes back collapsed', () => {
    function persistCollapsed(paneId: string) {
      localStorage.setItem(
        splitPaneStorageKey(paneId),
        JSON.stringify({ width: 280, collapsed: true }),
      );
    }

    test('the placeholder draws no rail for it', () => {
      // `SplitPaneLayout` restores this on mount, so a placeholder that always
      // drew a 280px rail would be a 252px jump the moment the chunk landed.
      persistCollapsed('agents');
      expect(shapeOf({ type: 'agents' })).toBe('detail-sheet');
      expect(shapeOf({ type: 'agent-edit', slug: 'a' })).toBe('detail-sheet');
    });

    test('one pane’s collapse says nothing about another’s', () => {
      persistCollapsed('agents');
      expect(shapeOf({ type: 'connections-tools' })).toBe('split-pane');
      // Plugins persists nothing at all — it mounts its pane without an id,
      // so it always starts expanded.
      expect(shapeOf({ type: 'apps', tab: 'library' })).toBe('split-pane');
    });

    test('an expanded or unreadable entry is not a collapse', () => {
      localStorage.setItem(
        splitPaneStorageKey('agents'),
        JSON.stringify({ width: 300, collapsed: false }),
      );
      expect(shapeOf({ type: 'agents' })).toBe('split-pane');
      localStorage.setItem(splitPaneStorageKey('agents'), 'not json');
      expect(shapeOf({ type: 'agents' })).toBe('split-pane');
    });

    /**
     * A source assertion, deliberately.
     *
     * The fact under test is that ONE string decides which persisted entry a
     * pane writes and which one the placeholder reads. Rendering a view proves
     * the pair agrees for whatever that view happens to pass today; it cannot
     * prove nobody re-typed the literal in the next view, which is the only way
     * this drifts — and it drifts silently, because a placeholder reading a key
     * nobody writes just looks like a pane that was never collapsed.
     *
     * Checked in both directions: no literal anywhere, AND every shared
     * constant actually reaching a `paneId`, so deleting the pane ids cannot
     * turn this green.
     */
    test('every persisted pane id comes from the shared constant, never a literal', () => {
      // `import.meta.url` is an http: URL under the jsdom environment, so this
      // resolves from the run root instead — which `test:focused` pins and
      // verifies before any test runs.
      const srcRoot = join(process.cwd(), 'src-ui', 'src');
      const files: string[] = [];
      const walk = (dir: string) => {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
          const full = join(dir, entry.name);
          if (entry.isDirectory()) {
            if (entry.name !== '__tests__') walk(full);
          } else if (full.endsWith('.tsx')) {
            files.push(full);
          }
        }
      };
      walk(srcRoot);
      expect(files.length).toBeGreaterThan(100);

      const literals: string[] = [];
      const wired = new Set<string>();
      for (const file of files) {
        const source = readFileSync(file, 'utf8');
        for (const match of source.matchAll(/paneId=(\{?)([^\s>}]*)/g)) {
          const value = match[2];
          if (match[1] === '') {
            literals.push(`${file.slice(srcRoot.length)} -> ${value}`);
          } else {
            wired.add(value);
          }
        }
      }

      expect(literals).toEqual([]);
      expect([...wired].sort()).toEqual(['AGENTS_PANE_ID']);
    });

    test('collapse is a desktop affordance and is ignored on mobile', () => {
      persistCollapsed('agents');
      expect(shapeOf({ type: 'agents' }, true)).toBe('split-pane');
    });
  });
});

describe('RoutePendingSkeleton renders the shape it resolved', () => {
  afterEach(() => {
    localStorage.clear();
    // Restoring jsdom's own absence of matchMedia, hence delete.
    delete (window as { matchMedia?: unknown }).matchMedia;
  });

  function renderFor(view: NavigationView) {
    return render(
      <RoutePendingSkeleton view={view} spec={resolvePageFrame(view)} />,
    );
  }

  test('mobile editor route: a detail sheet, no rail', () => {
    mockViewportIsMobile(true);
    const { container } = renderFor({ type: 'agent-edit', slug: 'a' });
    expect(
      container.querySelector('.route-pending--detail-sheet'),
    ).not.toBeNull();
    expect(container.querySelector('.route-pending__rail')).toBeNull();
    expect(
      container
        .querySelector('[role="status"][aria-busy="true"]')
        ?.getAttribute('aria-label'),
    ).toBe('Loading view');
  });

  test('the same route on desktop: rail and detail', () => {
    const { container } = renderFor({ type: 'agent-edit', slug: 'a' });
    expect(
      container.querySelector('.route-pending--split-pane'),
    ).not.toBeNull();
    expect(container.querySelector('.route-pending__rail')).not.toBeNull();
  });

  test('a persisted collapse on desktop: a detail sheet, no rail', () => {
    localStorage.setItem(
      splitPaneStorageKey('agents'),
      JSON.stringify({ width: 280, collapsed: true }),
    );
    const { container } = renderFor({ type: 'agents' });
    expect(
      container.querySelector('.route-pending--detail-sheet'),
    ).not.toBeNull();
    expect(container.querySelector('.route-pending__rail')).toBeNull();
  });

  test('a region inside a flush frame keeps the frame’s x-origin', () => {
    // Guidance's Commands tab is the one route that is both `flush` (declared
    // for a rail that runs to the frame edge) and railless, so without this the
    // placeholder sat 24px left of the list that replaced it.
    const commands = renderFor({ type: 'guidance', tab: 'commands' });
    expect(
      commands.container.querySelector('.route-pending--inset'),
    ).not.toBeNull();
    commands.unmount();

    // A region in an ordinary frame is already inside the frame's padding, and
    // a second inset would indent it twice.
    const settings = renderFor({ type: 'settings' });
    expect(settings.container.querySelector('.skeleton-block')).not.toBeNull();
    expect(
      settings.container.querySelector('.route-pending--inset'),
    ).toBeNull();
  });

  test('a caller with no route gets the unshaped placeholder', () => {
    const { container } = render(<RoutePendingSkeleton />);
    expect(container.querySelector('.route-pending')).toBeNull();
    expect(container.querySelector('.skeleton-list')).not.toBeNull();
  });
});

describe('the body while a route chunk is in flight (#3660)', () => {
  const published: Array<string | null> = [];
  let unsubscribe: () => void;

  beforeEach(() => {
    published.length = 0;
    unsubscribe = routeTransitionStore.subscribe(() => {
      published.push(routeTransitionStore.getSnapshot());
    });
  });

  afterEach(() => {
    unsubscribe();
  });

  test('cold: the header names Agents, and the body holds Agents’ shape — not the Apps Library list', async () => {
    const { container, rerender } = render(
      <AppViewContent
        {...baseProps}
        currentView={{ type: 'apps', tab: 'library' }}
      />,
    );
    expect(await screen.findByText('Installed apps list')).toBeTruthy();

    rerender(
      <AppViewContent {...baseProps} currentView={{ type: 'agents' }} />,
    );

    // The header already names the arriving route (that is archive#3659, and it is
    // the half that made the body's disagreement visible).
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(
      'Agents',
    );

    // The departing page is off screen. It is still in the DOM — React hid it
    // rather than unmounting it — so this must be a visibility assertion.
    expect(container.textContent).toContain('Installed apps list');
    expect(visibleText(container)).not.toContain('Installed apps list');

    //.and what replaced it holds the shape Agents will arrive in: a list
    // rail beside a detail pane, not a generic full-width row list.
    const placeholder = container.querySelector('.route-pending--split-pane');
    expect(placeholder).not.toBeNull();
    expect(placeholder?.querySelector('.route-pending__rail')).not.toBeNull();
    expect(placeholder?.querySelector('.route-pending__detail')).not.toBeNull();

    // Exactly one live region announces the wait, and it names the wait rather
    // than the route (the header already named the route).
    const statuses = container.querySelectorAll(
      '[role="status"][aria-busy="true"]',
    );
    expect(statuses).toHaveLength(1);
    expect(statuses[0].getAttribute('aria-label')).toBe('Loading view');

    // The suspension published itself, which is what makes the warm case's
    // silence below evidence rather than an inert channel.
    expect(published.filter(Boolean)).not.toHaveLength(0);

    vi.useFakeTimers();
    try {
      // A suspended module may start before the test installs its clock.
      // Start a fresh pending route instance under the fake clock.
      rerender(
        <AppViewContent
          {...baseProps}
          currentView={{ type: 'apps', tab: 'library' }}
        />,
      );
      rerender(
        <AppViewContent {...baseProps} currentView={{ type: 'agents' }} />,
      );
      act(() => vi.advanceTimersByTime(DEGRADED_QUERY_TIMEOUT_MS));
      expect(screen.getByRole('alert').textContent).toContain(
        'This view is taking longer to load.',
      );
      expect(routeTransitionStore.getSnapshot()).toBe('agents');
    } finally {
      vi.useRealTimers();
    }

    await act(async () => {
      agentsChunk.release();
      await agentsChunk.arrived;
    });

    expect(await screen.findByText('Agents detail')).toBeTruthy();
    expect(container.querySelector('.route-pending')).toBeNull();
    expect(routeTransitionStore.getSnapshot()).toBeNull();
  });

  test('warm: a chunk already in memory swaps with no placeholder at all', async () => {
    // Warm the SAME lazy component this file's cold case uses, here rather
    // than by inheriting the cold test's leftovers — React caches a resolved
    // `lazy` for the life of the module, so this really is the warm path,
    // and the test still is one when run on its own.
    const warmUp = render(
      <AppViewContent {...baseProps} currentView={{ type: 'agents' }} />,
    );
    await act(async () => {
      agentsChunk.release();
      await agentsChunk.arrived;
    });
    expect(await screen.findByText('Agents detail')).toBeTruthy();
    warmUp.unmount();

    const { container, rerender } = render(
      <AppViewContent
        {...baseProps}
        currentView={{ type: 'apps', tab: 'library' }}
      />,
    );
    expect(await screen.findByText('Installed apps list')).toBeTruthy();
    published.length = 0;

    rerender(
      <AppViewContent {...baseProps} currentView={{ type: 'agents' }} />,
    );

    expect(screen.getByText('Agents detail')).toBeTruthy();
    expect(visibleText(container)).not.toContain('Installed apps list');
    // No skeleton flashed. The fallback publishes on mount, so an empty
    // publication log is the same fact as an absent placeholder, observed a
    // second way.
    expect(container.querySelector('.route-pending')).toBeNull();
    expect(
      container.querySelector('[role="status"][aria-busy="true"]'),
    ).toBeNull();
    expect(published.filter(Boolean)).toHaveLength(0);
  });

  test('cold: Guidance’s Commands tab holds a region, not a rail (#3660 review M1)', async () => {
    // `guidance` carries the shared SPLIT_PANE spec whatever the tab, so the
    // frame alone would have drawn a rail here and then jumped to a
    // single-column list. The tab is in the URL before the chunk exists.
    const { container, rerender } = render(
      <AppViewContent
        {...baseProps}
        currentView={{ type: 'apps', tab: 'library' }}
      />,
    );
    expect(await screen.findByText('Installed apps list')).toBeTruthy();

    rerender(
      <AppViewContent
        {...baseProps}
        currentView={{ type: 'guidance', tab: 'commands' }}
      />,
    );

    expect(container.querySelector('.route-pending--split-pane')).toBeNull();
    expect(container.querySelector('.skeleton-block')).not.toBeNull();
    expect(visibleText(container)).not.toContain('Installed apps list');

    await act(async () => {
      guidanceChunk.release();
      await guidanceChunk.arrived;
    });
    expect(await screen.findByText('Slash commands list')).toBeTruthy();
  });

  // The Customize shell wraps every route, so crossing into or out of
  // Customize, or moving between two of its items, keeps the routed outlet
  // at one place in the tree and the departing page is held, not unmounted.
  test('cold, leaving a Customize item: the Tools page is held while Automations loads', async () => {
    const { container, rerender } = render(
      <AppViewContent
        {...baseProps}
        currentView={{ type: 'connections-tools' }}
      />,
    );
    expect(await screen.findByText('Tool servers list')).toBeTruthy();

    rerender(
      <AppViewContent {...baseProps} currentView={{ type: 'schedule' }} />,
    );

    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(
      'Automations',
    );
    expect(container.textContent).toContain('Tool servers list');
    expect(visibleText(container)).not.toContain('Tool servers list');
    expect(
      container.querySelectorAll('[role="status"][aria-busy="true"]'),
    ).toHaveLength(1);
    // The list leaves with the Customize item's header: the frame on screen
    // is the arriving page's, and Automations is not a Customize item.
    expect(container.querySelector('.customize-shell__nav')).toBeNull();

    await act(async () => {
      scheduleChunk.release();
      await scheduleChunk.arrived;
    });
    expect(await screen.findByText('Automations list')).toBeTruthy();
    expect(container.textContent).not.toContain('Tool servers list');
  });

  test('cold, between two Customize items: the Tools page is held while Knowledge loads, beside the same list', async () => {
    const { container, rerender } = render(
      <AppViewContent
        {...baseProps}
        currentView={{ type: 'connections-tools' }}
      />,
    );
    expect(await screen.findByText('Tool servers list')).toBeTruthy();
    const list = container.querySelector('.customize-shell__nav');
    expect(list).not.toBeNull();

    rerender(
      <AppViewContent
        {...baseProps}
        currentView={{ type: 'connections-knowledge' }}
      />,
    );

    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(
      'Knowledge',
    );
    expect(container.textContent).toContain('Tool servers list');
    expect(visibleText(container)).not.toContain('Tool servers list');
    expect(
      container.querySelectorAll('[role="status"][aria-busy="true"]'),
    ).toHaveLength(1);
    // The list is the same element throughout: it is not torn down either.
    expect(container.querySelector('.customize-shell__nav')).toBe(list);

    await act(async () => {
      knowledgeChunk.release();
      await knowledgeChunk.arrived;
    });
    expect(await screen.findByText('Knowledge sources')).toBeTruthy();
  });
});
