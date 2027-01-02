import { describe, expect, it } from 'vitest';
import {
  buildPluginListItems,
  filterPlugins,
  slugifyProjectName,
  toggleSetValue,
} from '../views/plugin-management/view-utils';

describe('plugin management utils', () => {
  it('filters plugins by display name and description', () => {
    const plugins = [
      {
        name: 'alpha',
        displayName: 'Alpha Tools',
        version: '1.0.0',
        description: 'Build pipeline',
        hasBundle: false,
      },
      {
        name: 'beta',
        displayName: 'Beta',
        version: '2.0.0',
        description: 'Observability',
        hasBundle: true,
      },
    ];

    expect(filterPlugins(plugins, 'alpha')).toEqual([plugins[0]]);
    expect(filterPlugins(plugins, 'observ')).toEqual([plugins[1]]);
  });

  it('builds list items and project slugs consistently', () => {
    expect(
      buildPluginListItems([
        {
          name: 'alpha',
          displayName: 'Alpha Tools',
          version: '1.0.0',
          description: 'Build pipeline',
          hasBundle: false,
        },
      ]),
    ).toEqual([
      {
        id: 'alpha',
        name: 'Alpha Tools',
        subtitle: 'v1.0.0 · Build pipeline',
      },
    ]);
    expect(slugifyProjectName('Alpha Tools / Layout')).toBe(
      'alpha-tools-layout',
    );
    expect(slugifyProjectName('***')).toBe('default');
  });

  it('keeps rejected plugin rows searchable by reason and visually distinct', () => {
    const rejected = {
      status: 'rejected' as const,
      name: 'Legacy_Plugin',
      displayName: 'Legacy_Plugin',
      rejection: {
        code: 'invalid-plugin-name' as const,
        reason: 'Plugin name is not canonical.',
        recovery: {
          kind: 'repair-manifest' as const,
          instruction: 'Use a lowercase name, then reload plugins.',
        },
      },
    };
    expect(filterPlugins([rejected], 'canonical')).toEqual([rejected]);
    expect(filterPlugins([rejected], 'lowercase')).toEqual([rejected]);
    expect(buildPluginListItems([rejected])).toEqual([
      {
        id: 'rejected:Legacy_Plugin',
        name: 'Legacy_Plugin',
        subtitle: 'Not working · Plugin name is not canonical.',
      },
    ]);
  });

  it('toggles set values immutably', () => {
    const original = new Set(['alpha']);

    const added = toggleSetValue(original, 'beta');
    const removed = toggleSetValue(added, 'alpha');

    expect([...original]).toEqual(['alpha']);
    expect([...added].sort()).toEqual(['alpha', 'beta']);
    expect([...removed]).toEqual(['beta']);
  });
});
