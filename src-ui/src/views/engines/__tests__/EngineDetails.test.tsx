/**
 * @vitest-environment jsdom
 */

import type { AgentConnectionView } from '@kontourai/station-contracts/tool';
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const state = vi.hoisted(() => ({
  defaultId: undefined as string | undefined,
}));
vi.mock('../../../hooks/useNewChatDefaultEngineId', () => ({
  useNewChatDefaultEngineId: () => state.defaultId,
}));

import { EngineDetails } from '../EngineDetails';

function engine(overrides: Record<string, unknown> = {}) {
  return {
    id: 'claude',
    kind: 'agent',
    type: 'claude',
    name: 'Claude Code',
    enabled: true,
    status: 'ready',
    capabilities: ['agent-runtime'],
    config: { engineId: 'claude' },
    prerequisites: [],
    setup: { state: 'ready', detected: true, configured: true },
    runtimeCatalog: {
      source: 'live',
      models: [
        { id: 'a', name: 'A', originalId: 'a' },
        { id: 'b', name: 'B', originalId: 'b' },
      ],
    },
    ...overrides,
  } as unknown as AgentConnectionView;
}

const evidence = (status: 'passed' | 'failed', at: string) => ({
  evidenceVersion: 1,
  level: 'catalog-ready',
  observedAt: at,
  freshness: 'fresh',
  summary: 'x',
  smoke: { status: 'not-tested', freshness: 'unknown', turnLimit: 1 },
  check: { status, checkedAt: at },
});

describe('EngineDetails', () => {
  beforeEach(() => {
    state.defaultId = undefined;
  });

  test('says who owns the sign-in, the models, and the last check', () => {
    render(
      <EngineDetails
        connection={engine({
          readinessEvidence: evidence('passed', new Date().toISOString()),
        })}
        engineOn
        signInOwner="Claude Code's own"
      />,
    );
    expect(screen.getByText("Claude Code's own")).toBeTruthy();
    expect(screen.getByText('2 · live')).toBeTruthy();
    expect(screen.getByText(/^Passed /)).toBeTruthy();
    expect(screen.queryByText('Default for')).toBeNull();
  });

  test('a failed check reads Failed, and no check reads Not checked', () => {
    const { unmount } = render(
      <EngineDetails
        connection={engine({
          readinessEvidence: evidence('failed', new Date().toISOString()),
        })}
        engineOn
        signInOwner="x"
      />,
    );
    expect(screen.getByText(/^Failed /)).toBeTruthy();
    unmount();
    render(<EngineDetails connection={engine()} engineOn signInOwner="x" />);
    expect(screen.getByText('Not checked')).toBeTruthy();
  });

  test('names where new chats start only on the default engine, and says an off engine lists models when on', () => {
    state.defaultId = 'claude';
    render(
      <EngineDetails
        connection={engine({ runtimeCatalog: undefined, enabled: false })}
        engineOn={false}
        signInOwner="x"
      />,
    );
    expect(screen.getByText('Default for')).toBeTruthy();
    expect(screen.getByText('New chats')).toBeTruthy();
    expect(screen.getByText('Listed when on')).toBeTruthy();
  });
});
