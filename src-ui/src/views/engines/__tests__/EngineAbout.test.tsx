/**
 * @vitest-environment jsdom
 */

import { resolveEngineCapabilityMatrix } from '@kontourai/station-contracts/engine-capability-matrix';
import type { AgentConnectionView } from '@kontourai/station-contracts/tool';
import { render, screen, within } from '@testing-library/react';
import { describe, expect, test } from 'vitest';
import { deriveFeatures } from '../../../components/acp-connections/EngineCapabilitySummary';
import { EngineAbout } from '../EngineAbout';
import { describeEngine } from '../engine-rows';

function engine(id: string, name: string, type = id): AgentConnectionView {
  return {
    id,
    kind: 'agent',
    type,
    name,
    enabled: true,
    status: 'ready',
    capabilities: ['agent-runtime'],
    config: { engineId: id },
    prerequisites: [],
    setup: { state: 'ready', detected: true, configured: true },
  } as unknown as AgentConnectionView;
}

describe('EngineAbout', () => {
  test.each([
    ['claude', 'Claude Code'],
    ['codex', 'Codex'],
    ['opencode', 'OpenCode'],
  ])(
    '%s: the folded line, the checklist and the Engines list count the same features',
    (id, name) => {
      const connection = engine(id, name, id === 'opencode' ? 'acp' : id);
      render(<EngineAbout connection={connection} />);
      const features = deriveFeatures(
        resolveEngineCapabilityMatrix(connection.id, connection),
      );
      const have = features.filter((feature) => feature.supported).length;
      const summary = screen.getByText(
        new RegExp(`^About ${name} · ${have} of 6 features`),
      );
      expect(summary).toBeTruthy();
      // One checklist line per feature, supported or not.
      const list = screen.getAllByRole('list')[0];
      expect(within(list).getAllByRole('listitem')).toHaveLength(6);
      expect(within(list).queryAllByText(/not available/).length).toBe(
        6 - have,
      );
      // The Engines list says the same number for the same engine.
      expect(describeEngine(connection, []).features).toEqual({
        have,
        total: 6,
      });
    },
  );

  test('the safety notes are the gating and tools sentences, and recovery stays folded one level deeper', () => {
    render(<EngineAbout connection={engine('claude', 'Claude Code')} />);
    expect(
      screen.getByText(
        /Tool calls can require your approval|Station approves or blocks/,
      ),
    ).toBeTruthy();
    expect(screen.getByText(/2 safety notes/)).toBeTruthy();
    const recovery = screen.getByText(
      'Recovery after a restart, and other details',
    );
    expect(recovery.closest('details')?.hasAttribute('open')).toBe(false);
  });
});
