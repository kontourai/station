/**
 * @vitest-environment jsdom
 */

import type { IntegrationViewModel } from '@kontourai/station-sdk';
import { render } from '@testing-library/react';
import type { ReactElement } from 'react';
import { describe, expect, test } from 'vitest';
import {
  filterIntegrationItems,
  formToMcpJson,
  parseMcpJson,
} from '../views/integrations/utils';

const baseIntegration: IntegrationViewModel = {
  id: 'docs',
  kind: 'mcp',
  transport: 'stdio',
  command: 'npx',
  args: ['-y', '@example/server'],
  env: { TOKEN: 'abc' },
  displayName: 'Docs Server',
  description: 'Searches docs',
  connected: true,
  enabled: true,
  probe: {
    ok: true,
    toolCount: 2,
    checkedAt: '2026-08-14T18:00:00.000Z',
  },
};

describe('integrations utils', () => {
  test('formToMcpJson exports the launch config without stored values', () => {
    expect(formToMcpJson(baseIntegration)).toContain('"mcpServers"');
    expect(formToMcpJson(baseIntegration)).toContain('"command": "npx"');
    expect(formToMcpJson(baseIntegration)).not.toContain('"TOKEN"');
    expect(formToMcpJson(baseIntegration)).not.toContain('"abc"');
  });

  test('parseMcpJson parses mcpServers config back into an integration form', () => {
    const result = parseMcpJson(
      '{\n  "mcpServers": {\n    "docs": {\n      "command": "npx",\n      "args": ["-y", "@example/server"],\n      "env": { "TOKEN": "abc" }\n    }\n  }\n}',
      null,
    );

    expect(result).toEqual({
      error: null,
      form: {
        id: 'docs',
        kind: 'mcp',
        transport: 'stdio',
        command: 'npx',
        args: ['-y', '@example/server'],
        endpoint: '',
        displayName: 'docs',
        description: '',
        env: { TOKEN: 'abc' },
      },
    });
  });

  test('a redacted raw JSON round-trip keeps env omitted instead of clearing stored secrets', () => {
    const redacted: IntegrationViewModel = {
      ...baseIntegration,
      env: undefined,
      requiresEnvSecrets: true,
    };

    const result = parseMcpJson(formToMcpJson(redacted), redacted);

    expect(result.error).toBeNull();
    expect(result.form).not.toHaveProperty('env');
  });

  test('filterIntegrationItems filters by display name and description', () => {
    const items = filterIntegrationItems(
      [
        baseIntegration,
        {
          ...baseIntegration,
          id: 'db',
          displayName: 'Database Server',
          description: 'Accesses postgres',
          connected: false,
        },
      ],
      'postgres',
    );

    expect(items).toHaveLength(1);
    expect(items[0].id).toBe('db');
  });

  test('filterIntegrationItems renders the manifest icon over initials when declared', () => {
    const [item] = filterIntegrationItems(
      [{ ...baseIntegration, icon: '📋' }],
      '',
    );
    const { container } = render(item.icon as ReactElement);
    expect(container.textContent).toBe('📋');
  });
});
