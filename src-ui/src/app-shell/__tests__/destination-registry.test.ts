import { describe, expect, test } from 'vitest';
import { rankCommands } from '../../components/command-palette-utils';
import {
  APP_DESTINATION_REGISTRY,
  createDestinationRegistry,
  customizeItemForView,
  DEVELOPER_TOOLS_FLAG,
  type DestinationDefinition,
} from '../destination-registry';

describe('DestinationRegistry', () => {
  test('drives the exact panel and command-palette inventories from one authority', () => {
    // #2059 (design record D3): the left panel lists PLACES only. Activity is
    // the sole `sidebar` row — Home is `hiddenFromNav` and the panel renders
    // it directly, Notifications became the header's bell and Settings the
    // footer account menu's Open settings row, and the configuration
    // destinations moved behind the footer's Customize button.
    expect(
      APP_DESTINATION_REGISTRY.getSidebar().map(
        (destination) => destination.id,
      ),
    ).toEqual([]);
    // The developer-tools flag must not put a row back in the panel: it
    // gates Developer's SETTINGS entry now.
    expect(
      APP_DESTINATION_REGISTRY.getSidebar(new Set([DEVELOPER_TOOLS_FLAG])).map(
        (destination) => destination.id,
      ),
    ).toEqual([]);
    expect(
      APP_DESTINATION_REGISTRY.getPalette().map(
        (destination) => destination.id,
      ),
    ).toEqual([
      'home',
      'agents',
      'guidance-commands',
      'guidance-skills',
      'customize',
      'engines',
      'providers',
      'tools',
      'knowledge',
      // 6-OPS-32: Notifications and Profile are top-level destinations that
      // ⌘K could not reach at all — "notif" and "prof" each returned zero
      // results in a palette carrying 72 entries.
      'notifications',
      'station',
      'plugins',
      'schedule',
      'feature-previews',
      'appearance',
      'settings',
      'settings-station',
      'settings-defaults',
      'settings-device',
      'profile',
    ]);
    expect(
      APP_DESTINATION_REGISTRY.getPalette(new Set([DEVELOPER_TOOLS_FLAG])).map(
        (destination) => destination.id,
      ),
    ).toEqual([
      'home',
      'agents',
      'guidance-commands',
      'guidance-skills',
      'customize',
      'engines',
      'providers',
      'tools',
      'knowledge',
      'notifications',
      'station',
      'plugins',
      'schedule',
      'feature-previews',
      'developer',
      'monitoring',
      'appearance',
      'settings',
      'settings-station',
      'settings-defaults',
      'settings-device',
      'profile',
    ]);
  });

  // navigation-22 2 and 3: Go to, listed against the registry and nothing
  // else. The order is the design's; projects (30) and apps (40) are rows the
  // palette adds from live data, so no destination may take their places.
  test('Go to lists the design’s destinations in order, and no retired entry', () => {
    const goTo = APP_DESTINATION_REGISTRY.getPalette(
      new Set([DEVELOPER_TOOLS_FLAG]),
    )
      .filter((destination) => destination.palette?.goTo)
      .sort((a, b) => a.palette!.goTo!.order - b.palette!.goTo!.order);

    expect(goTo.map((destination) => destination.id)).toEqual([
      'home',
      'schedule',
      'customize',
      'agents',
      'guidance-skills',
      'engines',
      'providers',
      'tools',
      'knowledge',
      'station',
      'plugins',
      'settings',
    ]);
    expect(
      goTo.map((destination) => destination.palette!.goTo!.order),
    ).not.toEqual(expect.arrayContaining([30]));
    expect(
      goTo.map((destination) => destination.palette!.goTo!.order),
    ).not.toEqual(expect.arrayContaining([40]));
    // Retired or typed-only: none of these is a Go to row.
    const ids = goTo.map((destination) => destination.id);
    for (const retired of [
      'registry',
      'connections',
      'computers',
      'guidance-commands',
      'notifications',
      'feature-previews',
      'developer',
      'monitoring',
      'appearance',
      'profile',
    ]) {
      expect(ids, `${retired} is not a Go to row`).not.toContain(retired);
    }
    // The routes are the design's: Discover is Apps, Customize's items are
    // its own pages, and the Station page is /station.
    expect(
      Object.fromEntries(
        goTo.map((destination) => [destination.id, destination.route]),
      ),
    ).toMatchObject({
      home: '/',
      schedule: '/automations',
      customize: '/customize',
      engines: '/customize/engines',
      providers: '/customize/providers',
      tools: '/customize/tools',
      knowledge: '/customize/knowledge',
      station: '/station',
      plugins: '/apps',
      settings: '/settings',
    });
  });

  // #2059 acceptance: "Every removed destination remains reachable from the
  // palette and from a Settings entry point." This is the palette half. It
  // asserts the ROUTE, not the id, because the Skills page reaches the palette
  // under two entries of its own (`Commands` and `Skills`) rather than its own
  // id — an id-keyed check would have called it unreachable.
  test('every destination behind Customize is also reachable from the palette', () => {
    const flags = new Set([DEVELOPER_TOOLS_FLAG]);
    const paletteRoutes = new Set(
      APP_DESTINATION_REGISTRY.getPalette(flags).map(
        (destination) => destination.route,
      ),
    );
    for (const entry of APP_DESTINATION_REGISTRY.getCustomizeNav(flags)) {
      const destination = APP_DESTINATION_REGISTRY.get(entry.id);
      expect(
        paletteRoutes,
        `${entry.id} left the panel with no palette entry for ${destination?.route}`,
      ).toContain(destination?.route);
    }
  });

  // The first-release design took Plugins, Appearance, Developer and
  // Settings out of the Customize list, and Connections stopped being a
  // destination. Every surface the old chooser listed must still have a door:
  // the palette. The inventory is LITERAL, taken from the old chooser, because
  // deriving it from `getCustomizeNav()` would compare the projection with
  // itself and pass however it changed.
  test('every surface the old Customize chooser listed is still reachable from the palette', () => {
    const flags = new Set([DEVELOPER_TOOLS_FLAG]);
    const paletteRoutes = new Set(
      APP_DESTINATION_REGISTRY.getPalette(flags).map(
        (destination) => destination.route,
      ),
    );
    for (const route of [
      '/agents',
      '/guidance',
      // Connections was entered at its Engines section.
      '/customize/engines',
      // Plugins is Apps, which has no Customize item either.
      '/apps',
      '/developer',
      '/appearance',
      '/settings',
      // Computers became the Station page, which is not a Customize item.
      '/station',
    ]) {
      expect(paletteRoutes, `${route} has no palette entry`).toContain(route);
    }
    // The plugin catalogue is Apps › Discover; the Registry keeps no palette
    // entry of its own.
    expect(
      APP_DESTINATION_REGISTRY.getPalette(flags).map(
        (destination) => destination.id,
      ),
    ).not.toContain('registry');
  });

  // Words people learned for the retired Connections tabs that the new
  // labels do not contain. A literal list, so a keyword trim cannot drop one
  // silently; ranked by the palette's own scorer over the same label and
  // keywords the palette builds from each destination.
  test.each([
    ['tool servers', 'tools'],
    ['tool server', 'tools'],
    ['acp', 'engines'],
    ['search', 'knowledge'],
    ['set up', 'customize'],
    // Apps has no Customize item, so the palette is its standing door.
    ['apps', 'plugins'],
    ['discover', 'plugins'],
    ['library', 'plugins'],
    ['plugins', 'plugins'],
    // The Registry was replaced by Apps › Discover.
    ['registry', 'plugins'],
  ])('the palette answers "%s" with the %s destination first', (query, id) => {
    const commands = APP_DESTINATION_REGISTRY.getPalette(
      new Set([DEVELOPER_TOOLS_FLAG]),
    ).map((destination) => ({
      id: destination.id,
      label: destination.label(),
      group: 'Navigation',
      keywords: destination.keywords ? [...destination.keywords] : undefined,
      run: () => {},
    }));
    expect(rankCommands(query, commands)[0]?.id).toBe(id);
  });

  // A literal inventory, not a re-read of `getCustomizeNav()`: comparing the
  // projection against itself would pass however it changed.
  test('projects the six Customize items in their groups', () => {
    expect(APP_DESTINATION_REGISTRY.getCustomizeNav()).toEqual([
      {
        id: 'agents',
        group: 'your-agents',
        order: 10,
        label: 'Agents',
        route: '/agents',
      },
      {
        id: 'guidance',
        group: 'your-agents',
        order: 20,
        label: 'Skills',
        // Straight to the tab, so opening Skills is one history entry.
        route: '/guidance?tab=skills',
      },
      {
        id: 'engines',
        group: 'run-on',
        order: 10,
        label: 'Engines',
        route: '/customize/engines',
      },
      {
        id: 'providers',
        group: 'run-on',
        order: 20,
        label: 'Providers',
        route: '/customize/providers',
      },
      {
        id: 'tools',
        group: 'can-reach',
        order: 10,
        label: 'Tools',
        route: '/customize/tools',
      },
      {
        id: 'knowledge',
        group: 'can-reach',
        order: 20,
        label: 'Knowledge',
        route: '/customize/knowledge',
      },
    ]);
    // Apps is not a Customize item: it is reached from the palette, the
    // links that point at it and the old addresses' redirects. Registry is
    // absent too: its plugin catalogue is Apps › Discover.
    const ids = APP_DESTINATION_REGISTRY.getCustomizeNav().map(
      (entry) => entry.id,
    );
    expect(ids).not.toContain('plugins');
    expect(ids).not.toContain('registry');
    expect(
      APP_DESTINATION_REGISTRY.getCustomizeNav().map((entry) => entry.route),
    ).not.toContain('/apps');
    // The developer flag adds nothing: Developer is not a Customize item.
    expect(
      APP_DESTINATION_REGISTRY.getCustomizeNav(
        new Set([DEVELOPER_TOOLS_FLAG]),
      ).map((entry) => entry.id),
    ).toEqual([
      'agents',
      'guidance',
      'engines',
      'providers',
      'tools',
      'knowledge',
    ]);
  });

  test('every view a Customize item hosts belongs to that item', () => {
    const cases: Array<
      [Parameters<typeof customizeItemForView>[0], string | null]
    > = [
      [{ type: 'customize' }, 'customize'],
      [{ type: 'agents' }, 'agents'],
      [{ type: 'agent-edit', slug: 'planner' }, 'agents'],
      [{ type: 'guidance' }, 'guidance'],
      [{ type: 'connections-engines' }, 'engines'],
      [{ type: 'connections-engine-edit', id: 'claude' }, 'engines'],
      [{ type: 'connections-engine-new', providerId: 'custom' }, 'engines'],
      [{ type: 'connections-models' }, 'providers'],
      [{ type: 'connections-model-edit', id: 'ollama' }, 'providers'],
      [{ type: 'connections-tools' }, 'tools'],
      [{ type: 'connections-tool-edit', id: 'docs' }, 'tools'],
      [{ type: 'connections-knowledge' }, 'knowledge'],
      // Not Customize items.
      [{ type: 'connections-computers' }, null],
      [{ type: 'apps', tab: 'discover' }, null],
      [{ type: 'apps', tab: 'library' }, null],
      [{ type: 'settings' }, null],
      [{ type: 'home' }, null],
    ];
    for (const [view, item] of cases) {
      expect(customizeItemForView(view), view.type).toBe(item);
    }
  });

  test('refuses a destination that is both a panel place and a Customize nav entry', () => {
    expect(() =>
      createDestinationRegistry([
        {
          id: 'both',
          route: '/both',
          label: () => 'Both',
          sidebar: { order: 1 },
          customizeNav: { group: 'run-on', order: 1 },
        },
      ]),
    ).toThrow(/both a panel place and a Customize nav entry/);
  });

  test('refuses a Customize nav entry that is also hidden from nav', () => {
    expect(() =>
      createDestinationRegistry([
        {
          id: 'hidden',
          route: '/hidden',
          label: () => 'Hidden',
          hiddenFromNav: true,
          customizeNav: { group: 'run-on', order: 1 },
        },
      ]),
    ).toThrow(/cannot be hidden from nav and a Customize nav entry/);
  });

  test('refuses a relative Customize nav route override', () => {
    expect(() =>
      createDestinationRegistry([
        {
          id: 'relative',
          route: '/relative',
          label: () => 'Relative',
          customizeNav: { group: 'run-on', order: 1, route: 'engines' },
        },
      ]),
    ).toThrow(/absolute Station route for its Customize nav entry/);
  });

  test('orders a group by `order`, not by declaration order', () => {
    // The only ordering `getCustomizeNav` promises, and the only one its
    // consumer uses: `settingsSectionNavItems` partitions these rows by group,
    // so what has to be right is the sequence WITHIN a group. Declared
    // backwards on purpose — the real inventory happens to declare its rows
    // in `order` sequence, so against it a sort that did nothing at all would
    // pass.
    const registry = createDestinationRegistry([
      {
        id: 'second',
        route: '/second',
        label: () => 'Second',
        customizeNav: { group: 'run-on', order: 20 },
      },
      {
        id: 'first',
        route: '/first',
        label: () => 'First',
        customizeNav: { group: 'run-on', order: 10 },
      },
    ]);
    expect(registry.getCustomizeNav().map((entry) => entry.id)).toEqual([
      'first',
      'second',
    ]);
  });

  test('lists the groups in page order before ordering within each', () => {
    // Declared against the grain: a later group with a lower order first.
    const registry = createDestinationRegistry([
      {
        id: 'reach',
        route: '/reach',
        label: () => 'Reach',
        customizeNav: { group: 'can-reach', order: 1 },
      },
      {
        id: 'agent',
        route: '/agent',
        label: () => 'Agent',
        customizeNav: { group: 'your-agents', order: 50 },
      },
      {
        id: 'run',
        route: '/run',
        label: () => 'Run',
        customizeNav: { group: 'run-on', order: 5 },
      },
    ]);
    expect(registry.getCustomizeNav().map((entry) => entry.id)).toEqual([
      'agent',
      'run',
      'reach',
    ]);
  });

  test('refuses two Customize nav entries in one slot, but not across groups', () => {
    expect(() =>
      createDestinationRegistry([
        {
          id: 'one',
          route: '/one',
          label: () => 'One',
          customizeNav: { group: 'run-on', order: 1 },
        },
        {
          id: 'two',
          route: '/two',
          label: () => 'Two',
          customizeNav: { group: 'run-on', order: 1 },
        },
      ]),
    ).toThrow(/Duplicate Customize nav destination order: run-on:1/);
    // Order is unique within a group, not globally: two groups may each have a
    // first row, and refusing that would make the orders one shared sequence.
    expect(() =>
      createDestinationRegistry([
        {
          id: 'one',
          route: '/one',
          label: () => 'One',
          customizeNav: { group: 'run-on', order: 1 },
        },
        {
          id: 'two',
          route: '/two',
          label: () => 'Two',
          customizeNav: { group: 'can-reach', order: 1 },
        },
      ]),
    ).not.toThrow();
  });

  describe('a person’s pins', () => {
    const registry = createDestinationRegistry([
      {
        id: 'agent',
        route: '/agent',
        label: () => 'Agent',
        customizeNav: { group: 'your-agents', order: 1 },
      },
      {
        id: 'run',
        route: '/run',
        label: () => 'Run',
        customizeNav: { group: 'run-on', order: 1, route: '/run?tab=a' },
      },
      {
        id: 'preview-item',
        route: '/preview-item',
        label: () => 'Preview item',
        previewFlag: 'preview-item',
        customizeNav: { group: 'can-reach', order: 1 },
      },
      // A place that is not a Customize item: it cannot be pinned.
      {
        id: 'place',
        route: '/place',
        label: () => 'Place',
        palette: { order: 1 },
      },
    ]);

    test('resolve in the order pinned, not the order the Customize list shows', () => {
      expect(
        registry
          .resolveCustomizePins(['run', 'agent'])
          .map((entry) => entry.id),
      ).toEqual(['run', 'agent']);
      expect(
        registry
          .resolveCustomizePins(['agent', 'run'])
          .map((entry) => entry.id),
      ).toEqual(['agent', 'run']);
    });

    test('carry the Customize entry’s label and route override', () => {
      expect(registry.resolveCustomizePins(['run'])).toEqual([
        {
          id: 'run',
          group: 'run-on',
          order: 1,
          label: 'Run',
          route: '/run?tab=a',
        },
      ]);
    });

    test('skip an id that is unknown, is not a Customize item, or repeats', () => {
      expect(
        registry
          .resolveCustomizePins(['gone', 'place', 'run', 'run', 'agent'])
          .map((entry) => entry.id),
      ).toEqual(['run', 'agent']);
    });

    test('skip an item whose preview is off, and list it when the preview is on', () => {
      expect(
        registry
          .resolveCustomizePins(['preview-item', 'agent'])
          .map((entry) => entry.id),
      ).toEqual(['agent']);
      expect(
        registry
          .resolveCustomizePins(
            ['preview-item', 'agent'],
            new Set(['preview-item']),
          )
          .map((entry) => entry.id),
      ).toEqual(['preview-item', 'agent']);
    });

    test('add no static sidebar row, so a pin is only ever one person’s', () => {
      expect(registry.getSidebar()).toEqual([]);
      expect(
        APP_DESTINATION_REGISTRY.resolveCustomizePins([
          'providers',
          'tools',
        ]).map((entry) => entry.id),
      ).toEqual(['providers', 'tools']);
      expect(APP_DESTINATION_REGISTRY.getSidebar()).toEqual([]);
    });
  });

  test('keeps registered preview surfaces wired while advertising only enabled ones', () => {
    const preview: DestinationDefinition = {
      id: 'preview',
      route: '/preview',
      label: () => 'Preview',
      previewFlag: 'preview-surface',
      hiddenFromNav: true,
      palette: { order: 1 },
    };
    const registry = createDestinationRegistry([preview]);

    expect(registry.getRegistered()).toHaveLength(1);
    expect(registry.getAdvertised()).toEqual([]);
    expect(
      registry
        .getAdvertised(new Set(['preview-surface']))
        .map((entry) => entry.id),
    ).toEqual(['preview']);
  });

  test('the Inbox destination uses its canonical URL, label, and Needs you badge', () => {
    const notifications = APP_DESTINATION_REGISTRY.get('notifications');
    expect(notifications?.route).toBe('/inbox');
    expect(notifications?.label()).toBe('Inbox');
    expect(notifications?.badge?.({ attentionCount: 0 })).toBeNull();
    expect(notifications?.badge?.({ attentionCount: 3 })).toEqual({
      count: 3,
      label: '3 need you',
    });
  });

  test('does not resolve render-time labels during composition or projection', () => {
    let labelCalls = 0;
    const registry = createDestinationRegistry([
      {
        id: 'late-label',
        route: '/late-label',
        label: () => {
          labelCalls += 1;
          return 'Localized later';
        },
        sidebar: { order: 1 },
      },
    ]);

    expect(labelCalls).toBe(0);
    const [destination] = registry.getSidebar();
    expect(labelCalls).toBe(0);
    expect(destination?.label()).toBe('Localized later');
    expect(labelCalls).toBe(1);
  });

  test('owns exact root routing and semantic management grouping', () => {
    expect(APP_DESTINATION_REGISTRY.resolveExactRoute('/automations')).toEqual({
      type: 'schedule',
    });
    expect(
      APP_DESTINATION_REGISTRY.getDestinationForView({
        type: 'connections-model-edit',
        id: 'ollama',
      })?.id,
    ).toBe('providers');
  });

  test('returns frozen definitions and projections from immutable composition', () => {
    const registry = createDestinationRegistry([
      {
        id: 'one',
        route: '/one',
        label: () => 'One',
        keywords: ['first'],
        sidebar: { order: 1 },
        palette: { order: 1, params: { tab: 'one' } },
      },
      {
        id: 'two',
        route: '/two',
        label: () => 'Two',
        customizeNav: { group: 'run-on', order: 1 },
      },
    ]);
    const [definition, navDefinition] = registry.getRegistered();

    expect(Object.isFrozen(registry.getRegistered())).toBe(true);
    expect(Object.isFrozen(registry.getSidebar())).toBe(true);
    expect(Object.isFrozen(registry.getPalette())).toBe(true);
    expect(Object.isFrozen(registry.getCustomizeNav())).toBe(true);
    expect(Object.isFrozen(registry.getCustomizeNav()[0])).toBe(true);
    expect(Object.isFrozen(definition)).toBe(true);
    expect(Object.isFrozen(definition?.keywords)).toBe(true);
    expect(Object.isFrozen(definition?.sidebar)).toBe(true);
    expect(Object.isFrozen(definition?.palette?.params)).toBe(true);
    expect(Object.isFrozen(navDefinition?.customizeNav)).toBe(true);
  });

  // Published plugins still name the ids of the places Apps and Customize
  // replaced.
  test('the retired registry and connections ids name Apps and Customize', () => {
    expect(APP_DESTINATION_REGISTRY.get('registry')?.id).toBe('plugins');
    expect(APP_DESTINATION_REGISTRY.get('connections')?.id).toBe('customize');
  });

  test.each([
    [
      'duplicate ids',
      [
        { id: 'same', route: '/one', label: () => 'One' },
        { id: 'same', route: '/two', label: () => 'Two' },
      ],
      /Duplicate destination id/,
    ],
    [
      'an alias that is another destination id',
      [
        {
          id: 'one',
          route: '/one',
          label: (): string => 'One',
          aliases: ['two'],
        },
        { id: 'two', route: '/two', label: (): string => 'Two' },
      ],
      /alias must be a free, nonempty id: two/,
    ],
    [
      'an alias two destinations claim',
      [
        {
          id: 'one',
          route: '/one',
          label: (): string => 'One',
          aliases: ['old'],
        },
        {
          id: 'two',
          route: '/two',
          label: (): string => 'Two',
          aliases: ['old'],
        },
      ],
      /alias must be a free, nonempty id: old/,
    ],
    [
      'relative routes',
      [{ id: 'bad', route: 'relative', label: () => 'Bad' }],
      /absolute Station route/,
    ],
    [
      'duplicate exact routes',
      [
        {
          id: 'one',
          route: '/same',
          label: (): string => 'One',
          view: { type: 'home' },
        },
        {
          id: 'two',
          route: '/same',
          label: (): string => 'Two',
          view: { type: 'settings' },
        },
      ],
      /Duplicate exact destination route/,
    ],
    [
      'duplicate sidebar order slots',
      [
        {
          id: 'one',
          route: '/one',
          label: (): string => 'One',
          sidebar: { section: 'system', order: 1 },
        },
        {
          id: 'two',
          route: '/two',
          label: (): string => 'Two',
          sidebar: { section: 'system', order: 1 },
        },
      ],
      /Duplicate sidebar destination order/,
    ],
    [
      'duplicate command-palette order slots',
      [
        {
          id: 'one',
          route: '/one',
          label: (): string => 'One',
          palette: { order: 1 },
        },
        {
          id: 'two',
          route: '/two',
          label: (): string => 'Two',
          palette: { order: 1 },
        },
      ],
      /Duplicate command-palette destination order/,
    ],
  ] as const)(
    'rejects %s at the composition seam',
    (_label, entries, error) => {
      expect(() => createDestinationRegistry(entries)).toThrow(error);
    },
  );

  // Playbooks are Skills. The palette entry that named the retired concept is
  // gone; the one that replaced it keeps the retired words as KEYWORDS, so
  // someone who learned "playbooks" still finds the surface while reading the
  // one noun that survives.
  // Palette membership (Commands in, Playbooks out) is the exact inventory
  // above; this pins only what that inventory cannot see.
  test('the retired Playbooks palette entry is replaced by Commands', () => {
    const commands = APP_DESTINATION_REGISTRY.get('guidance-commands');
    expect(commands?.label()).toBe('Commands');
    expect(commands?.keywords).toContain('playbooks');
  });
});
