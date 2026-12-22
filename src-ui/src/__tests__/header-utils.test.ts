import { describe, expect, test } from 'vitest';
import { getHelpPrompts } from '../components/header/help-prompts';
import { sectionCrumbs } from '../components/header/section-crumbs';
import { getHeaderBreadcrumb } from '../components/header/utils';
import type { NavigationView } from '../types';

/** The whole trail: what the header paints, then what its lazy crumbs add. */
function sectionTrail(view: NavigationView) {
  const breadcrumb = getHeaderBreadcrumb(view);
  return { section: breadcrumb?.section, ...sectionCrumbs(breadcrumb?.view) };
}

describe('header utils', () => {
  test.each(['project-files', 'project-edit'] as const)(
    'keeps the project breadcrumb on %s',
    (type) => {
      expect(getHeaderBreadcrumb({ type, slug: 'alpha' })).toEqual({
        projectSlug: 'alpha',
      });
    },
  );
  test.each<[NavigationView, string | undefined]>([
    [{ type: 'apps', tab: 'discover' }, 'Apps'],
    [{ type: 'registry' }, 'Apps'],
    [{ type: 'registry', tab: 'skills' }, 'Customize'],
    [{ type: 'registry', tab: 'integrations' }, 'Customize'],
    [{ type: 'developer' }, 'Developer'],
    [{ type: 'schedule' }, 'Automations'],
    [{ type: 'automation', name: 'digest' }, 'Automations'],
    [{ type: 'settings' }, 'Settings'],
    [{ type: 'appearance' }, 'Appearance'],
    [{ type: 'profile' }, 'Profile'],
    [{ type: 'notifications' }, 'Inbox'],
    [{ type: 'home' }, undefined],
  ])('names the section of %o', (view, section) => {
    expect(getHeaderBreadcrumb(view)?.section).toBe(section);
  });
  test('offers concrete reads of this Station and scopes project questions', () => {
    expect(getHelpPrompts()[0].prompt).toContain('list_active_work');
    expect(getHelpPrompts()[1].prompt).toContain('system_status');
    expect(getHelpPrompts({ type: 'connections-tools' })[0].prompt).toContain(
      'list_integrations',
    );
    expect(getHelpPrompts({ type: 'schedule' })[0].prompt).toContain(
      'get_job_logs',
    );
    expect(
      getHelpPrompts({
        type: 'layout',
        projectSlug: 'alpha',
        layoutSlug: 'coding',
      })[0].prompt,
    ).toContain('project "alpha"');
  });

  test('resolves breadcrumb details for layout, project, and section views', () => {
    expect(
      getHeaderBreadcrumb({
        type: 'layout',
        projectSlug: 'alpha',
        layoutSlug: 'coding',
      }),
    ).toEqual({ projectSlug: 'alpha' });
    expect(getHeaderBreadcrumb({ type: 'project', slug: 'alpha' })).toEqual({
      projectSlug: 'alpha',
    });
    // A direct pane route names its project and which pane it shows.
    expect(
      getHeaderBreadcrumb({
        type: 'workspace-pane',
        projectSlug: 'alpha',
        descriptorId: 'pane:builtin:workspace-preview:browser-preview',
        instanceId: 'browser-preview:1',
      }),
    ).toEqual({
      projectSlug: 'alpha',
      paneDescriptorId: 'pane:builtin:workspace-preview:browser-preview',
    });
    // Standalone views now carry a section crumb that climbs to its root.
    expect(sectionTrail({ type: 'agents' })).toEqual({
      section: 'Agents',
      sectionRoot: { type: 'agents' },
    });
    expect(sectionTrail({ type: 'agent-edit', slug: 'a1' })).toEqual({
      section: 'Agents',
      sectionRoot: { type: 'agents' },
    });
    expect(sectionTrail({ type: 'settings' })).toEqual({
      section: 'Settings',
      sectionRoot: { type: 'settings' },
    });
    // Connections' parts are Customize items now.
    expect(sectionTrail({ type: 'connections-tools' })).toEqual({
      section: 'Customize',
      sectionRoot: { type: 'customize' },
      item: { label: 'Tools' },
    });
    expect(sectionTrail({ type: 'customize' })).toEqual({
      section: 'Customize',
      sectionRoot: { type: 'customize' },
    });
    // A Customize item names itself after "Customize"; a page under its list
    // links back to the list, and Add engine names itself last.
    expect(sectionTrail({ type: 'connections-engines' })).toEqual({
      section: 'Customize',
      sectionRoot: { type: 'customize' },
      item: { label: 'Engines' },
    });
    expect(
      sectionTrail({ type: 'connections-engine-edit', id: 'codex' }),
    ).toEqual({
      section: 'Customize',
      sectionRoot: { type: 'customize' },
      item: { label: 'Engines', view: { type: 'connections-engines' } },
    });
    expect(
      sectionTrail({ type: 'connections-engine-edit', id: 'new' }),
    ).toEqual({
      section: 'Customize',
      sectionRoot: { type: 'customize' },
      item: { label: 'Engines', view: { type: 'connections-engines' } },
      leaf: 'Add an engine',
    });
    expect(
      sectionTrail({ type: 'connections-engine-new', providerId: 'x' }),
    ).toEqual({
      section: 'Customize',
      sectionRoot: { type: 'customize' },
      item: { label: 'Engines', view: { type: 'connections-engines' } },
      leaf: 'Add an engine',
    });
    // Computers is not a Customize item.
    expect(sectionTrail({ type: 'connections-computers' })).toEqual({
      section: 'Computers',
      sectionRoot: { type: 'connections-computers' },
    });
  });
});
