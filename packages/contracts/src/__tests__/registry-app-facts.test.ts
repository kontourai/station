import { describe, expect, test } from 'vitest';
import { deriveRegistryAppFacts, parseRegistryAppFacts } from '../catalog.js';
import {
  isWorkspacePaneAppScreen,
  parseWorkspacePaneDescriptor,
} from '../workspace-pane.js';

/** A complete Workspace Pane declaration from the plugin `demo`. */
const pane = (overrides: Record<string, unknown> = {}) => ({
  version: '1.0',
  id: 'demo-pane',
  name: 'Demo',
  rendererId: 'renderer:demo',
  renderer: { kind: 'plugin-component', name: 'demo-pane' },
  placement: { supportedRegions: ['primary'] },
  modes: [{ id: 'default' }],
  provenance: { origin: 'plugin', pluginId: 'demo' },
  lifecycle: { stage: 'stable' },
  ...overrides,
});

const tabs = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    id: `tab-${index}`,
    label: `Tab ${index}`,
    component: 'tab',
  }));

describe('deriveRegistryAppFacts', () => {
  test('a plugin with no layout and no pane is not an app', () => {
    expect(
      deriveRegistryAppFacts({
        manifest: { capabilities: ['routing'] },
        layouts: [],
      }),
    ).toEqual({ kind: 'none' });
  });

  test('a layout bound to a repository opens only in a project and works with files', () => {
    expect(
      deriveRegistryAppFacts({
        manifest: {},
        layouts: [{ workspaceBinding: 'repository', tabs: tabs(1) }],
      }),
    ).toMatchObject({
      opensAs: ['project-view'],
      worksWith: ['files-and-code'],
    });
  });

  test('a Coding layout record is repository-bound even without the binding', () => {
    expect(
      deriveRegistryAppFacts({
        manifest: {},
        layouts: [{ type: 'coding', tabs: tabs(1) }],
      }),
    ).toMatchObject({
      opensAs: ['project-view'],
      worksWith: ['files-and-code'],
    });
  });

  test('counts only host actions that send a prompt', () => {
    const facts = deriveRegistryAppFacts({
      manifest: {
        workspacePaneHost: {
          actions: [
            {
              label: 'Daily overview',
              intent: { kind: 'plugin-prompt', promptId: 'daily' },
            },
            {
              label: 'Summarize',
              intent: { kind: 'prompt', prompt: 'Summarize this' },
            },
            { label: 'Open settings', intent: { kind: 'navigate' } },
            // Names no prompt, so sends none.
            { label: 'Nothing', intent: { kind: 'plugin-prompt' } },
          ],
        },
      },
      layouts: [{ tabs: tabs(1) }],
    });
    expect(facts).toMatchObject({
      promptActions: ['Daily overview', 'Summarize'],
    });
  });

  test('a tab action of a plugin layout adds no prompt of its own (#5462)', () => {
    const facts = deriveRegistryAppFacts({
      manifest: {
        name: 'demo',
        workspacePaneHost: {
          actions: [
            {
              label: 'Log activity',
              intent: { kind: 'plugin-prompt', promptId: 'activity' },
            },
          ],
        },
      },
      layouts: [
        {
          tabs: [
            {
              id: 'a',
              label: 'A',
              component: 'a',
              actions: [
                {
                  type: 'prompt',
                  label: 'Review activity',
                  data: 'demo:activity',
                },
                {
                  type: 'prompt',
                  label: 'Summarize',
                  data: 'Summarize this tab',
                },
              ],
            },
          ],
        },
      ],
    });
    // The first tab action runs as the package action it names; Station
    // refuses the second at runtime, so it sends nothing.
    expect(facts).toMatchObject({ promptActions: ['Log activity'] });
  });

  test('a pane action counts its prompt text, and one with none is not counted (#5462)', () => {
    const facts = deriveRegistryAppFacts({
      manifest: {
        workspacePanes: [
          {
            name: 'Pulse',
            placement: { supportedRegions: ['primary'] },
            actions: [
              { type: 'prompt', label: 'Explain', data: 'Explain this' },
              { type: 'prompt', label: 'Explain again', data: 'Explain this' },
              { type: 'prompt', label: 'Empty' },
              { type: 'prompt', label: 'Empty' },
            ],
          },
        ],
      },
      layouts: [],
    });
    expect(facts).toMatchObject({ promptActions: ['Explain'] });
  });

  test('says whether screen code runs inside Station', () => {
    expect(
      deriveRegistryAppFacts({
        manifest: { entrypoint: 'src/index.tsx' },
        layouts: [{ tabs: tabs(1) }],
      }),
    ).toMatchObject({ inProcessScreen: true });
    expect(
      deriveRegistryAppFacts({ manifest: {}, layouts: [{ tabs: tabs(1) }] }),
    ).toMatchObject({ inProcessScreen: false });
  });

  test('a pane that needs a Task works with Tasks and opens inside a project', () => {
    expect(
      deriveRegistryAppFacts({
        manifest: {
          name: 'demo',
          workspacePanes: [
            pane({
              modes: [{ id: 'default', contextRequirement: { task: true } }],
            }),
          ],
        },
        layouts: [],
      }),
    ).toMatchObject({ opensAs: ['project-view'], worksWith: ['tasks'] });
  });

  // Discover and Library answer "does it open as an app" with one rule:
  // isWorkspacePaneAppScreen, the helper Library's Add to my apps reads.
  test.each([
    ['a mode that needs nothing', {}, ['screen']],
    [
      'only modes that need a project',
      { modes: [{ id: 'p', contextRequirement: { project: true } }] },
      ['project-view'],
    ],
    [
      'only modes that need a session',
      { modes: [{ id: 's', contextRequirement: { session: true } }] },
      ['project-view'],
    ],
    [
      'one mode that needs a project and one that needs nothing',
      {
        modes: [
          { id: 'p', contextRequirement: { project: true } },
          { id: 'app' },
        ],
      },
      ['screen'],
    ],
    [
      'a renderer another plugin is credited with',
      { provenance: { origin: 'plugin', pluginId: 'other' } },
      ['project-view'],
    ],
    [
      'a docked-only placement',
      { placement: { supportedRegions: ['docked'] } },
      ['pane'],
    ],
  ])('a primary pane with %s opens as %j', (_label, overrides, opensAs) => {
    const descriptor = pane(overrides as Record<string, unknown>);
    expect(
      deriveRegistryAppFacts({
        manifest: { name: 'demo', workspacePanes: [descriptor] },
        layouts: [],
      }),
    ).toMatchObject({ opensAs });
    const parsed = parseWorkspacePaneDescriptor(descriptor);
    expect(parsed).not.toBeNull();
    expect(
      parsed !== null &&
        parsed.provenance.pluginId === 'demo' &&
        isWorkspacePaneAppScreen(parsed),
    ).toBe(opensAs.includes('screen'));
  });

  test('refuses a tab list over the bound instead of truncating it', () => {
    expect(
      deriveRegistryAppFacts({ manifest: {}, layouts: [{ tabs: tabs(32) }] }),
    ).toMatchObject({ kind: 'app' });
    expect(
      deriveRegistryAppFacts({ manifest: {}, layouts: [{ tabs: tabs(33) }] }),
    ).toBeNull();
  });

  test('refuses a tab with no label', () => {
    expect(
      deriveRegistryAppFacts({
        manifest: {},
        layouts: [{ tabs: [{ id: 'a', component: 'a' }] }],
      }),
    ).toBeNull();
  });
});

describe('parseRegistryAppFacts', () => {
  const app = deriveRegistryAppFacts({
    manifest: { agents: [{}], integrations: { required: ['tools'] } },
    layouts: [{ tabs: tabs(2) }],
  });

  test('reads back what derivation produces', () => {
    expect(app).not.toBeNull();
    expect(parseRegistryAppFacts(JSON.parse(JSON.stringify(app)))).toEqual(app);
    expect(parseRegistryAppFacts({ kind: 'none' })).toEqual({ kind: 'none' });
    // A field a newer writer adds does not make it unknown.
    expect(parseRegistryAppFacts({ kind: 'none', reason: 'skills' })).toEqual({
      kind: 'none',
    });
  });

  test('refuses values outside the shape or its bounds', () => {
    const labels = (count: number) =>
      Array.from({ length: count }, (_, index) => `Label ${index}`);
    expect(
      parseRegistryAppFacts({ ...app, screens: labels(32) }),
    ).not.toBeNull();
    expect(parseRegistryAppFacts({ ...app, screens: labels(33) })).toBeNull();
    expect(parseRegistryAppFacts({ ...app, screens: ['A', 'A'] })).toBeNull();
    expect(parseRegistryAppFacts({ ...app, opensAs: ['window'] })).toBeNull();
    expect(parseRegistryAppFacts({ ...app, agents: -1 })).toBeNull();
    expect(parseRegistryAppFacts('app')).toBeNull();
  });
});
