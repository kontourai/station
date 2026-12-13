/**
 * @vitest-environment jsdom
 */

import { resolveEngineCapabilityMatrix } from '@kontourai/station-contracts/engine-capability-matrix';
import type { AgentConnectionView } from '@kontourai/station-contracts/tool';
import { fireEvent, render, screen, within } from '@testing-library/react';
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
      // Folded, the card is its one line: no checklist until it is opened.
      expect(screen.queryAllByRole('list')).toHaveLength(0);
      fireEvent.click(screen.getByRole('button', { name: /^About / }));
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

  test('the toggle is the card heading, and the safety notes and recovery open one level at a time', () => {
    render(
      <EngineAbout
        connection={{
          ...engine('claude', 'Claude Code'),
          continuity: {
            resume: 'same-session',
            fork: 'replay-seed',
            rewind: 'none',
          },
        }}
      />,
    );
    // The toggle is the card's h2, the size of its neighbours' titles.
    const heading = screen.getByRole('heading', { level: 2 });
    expect(
      within(heading).getByRole('button', { name: /^About / }),
    ).toBeTruthy();
    expect(
      screen.queryByText(/Tool calls can require your approval/),
    ).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^About / }));
    expect(
      screen.getByText(
        /Tool calls can require your approval|Station approves or blocks/,
      ),
    ).toBeTruthy();
    expect(screen.getByText(/2 safety notes/)).toBeTruthy();
    const recovery = screen.getByRole('button', {
      name: 'Recovery after a restart, and other details',
    });
    expect(recovery.getAttribute('aria-expanded')).toBe('false');
    expect(recovery.closest('details')).toBeNull();
    fireEvent.click(recovery);
    expect(recovery.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText(/Compaction owner/)).toBeTruthy();
    expect(screen.getByText('Copies the transcript only')).toBeTruthy();
  });
});
