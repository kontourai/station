import { describe, expect, test } from 'vitest';
import { STATION_DEFAULT_ORCHESTRATION_TOOLS } from '../agent.js';
import {
  type ChatStationToolsReason,
  chatStationTools,
  chatStationToolsDelivery,
  parseChatStationToolsReceipt,
  stationToolsReasonMessage,
} from '../chat-station-tools.js';

const SET = [...STATION_DEFAULT_ORCHESTRATION_TOOLS];

describe('the Station tools receipt a start records', () => {
  test('a delivered list and a reason are each read back as written', () => {
    expect(
      parseChatStationToolsReceipt({
        version: 1,
        tools: SET,
        route: 'session-key',
      }),
    ).toEqual({ version: 1, tools: SET, route: 'session-key' });
    expect(
      parseChatStationToolsReceipt({
        version: 1,
        tools: [],
        reason: 'removed',
      }),
    ).toEqual({ version: 1, tools: [], reason: 'removed' });
  });

  test.each([
    [
      'tools and a reason at once',
      { tools: ['get_task'], reason: 'removed', route: 'in-process' },
    ],
    ['tools with no route', { tools: ['get_task'] }],
    ['no tools and no reason', { tools: [] }],
    ['a reason it does not know', { tools: [], reason: 'because' }],
    [
      'a name that is not a tool name',
      { tools: ['Get Task'], route: 'in-process' },
    ],
    ['a route it does not know', { tools: ['get_task'], route: 'url' }],
    ['another version', { version: 2, tools: [], reason: 'removed' }],
  ])('refuses %s', (_name, value) => {
    expect(
      parseChatStationToolsReceipt({ version: 1, ...value }),
    ).toBeUndefined();
    expect(
      chatStationTools({ version: 1, ...value }, undefined),
    ).toBeUndefined();
  });
});

describe('the fact a Session summary carries', () => {
  const delivered = { version: 1, tools: SET, route: 'session-key' };

  test('the tools stand while the engine refused nothing', () => {
    expect(
      chatStationTools(delivered, {
        undelivered: [
          { capability: 'toolServers', id: 'reports', reason: 'not-found' },
        ],
      }),
    ).toEqual({ tools: SET, route: 'session-key' });
  });

  test('an engine that refused station-control leaves none, with why', () => {
    const refused = (reason: 'engine-capability-absent' | 'delivery-failed') =>
      chatStationTools(delivered, {
        undelivered: [
          { capability: 'toolServers', id: 'station-control', reason },
        ],
      });
    expect(refused('engine-capability-absent')).toEqual({
      tools: [],
      reason: 'engine-outdated',
    });
    expect(refused('delivery-failed')).toEqual({
      tools: [],
      reason: 'delivery-failed',
    });
  });

  test('every reason has its own line, naming the engine where it matters', () => {
    const reasons: ChatStationToolsReason[] = [
      'station-agent',
      'removed',
      'hosted',
      'switch-off',
      'engine-unsupported',
      'engine-outdated',
      'no-tools',
      'unavailable',
      'agent-started',
      'not-started-with',
      'declined',
      'station-control',
      'delivery-failed',
    ];
    const lines = reasons.map((reason) =>
      stationToolsReasonMessage(reason, 'Kiro'),
    );
    expect(new Set(lines).size).toBe(reasons.length);
    for (const line of lines) expect(line.length).toBeLessThan(100);
    expect(stationToolsReasonMessage('engine-unsupported', 'Kiro')).toContain(
      'Kiro',
    );
    expect(chatStationToolsDelivery('session-key', 'Kiro')).toContain('Kiro');
    expect(chatStationToolsDelivery('in-process', 'Claude Code')).toContain(
      'Claude Code',
    );
  });
});
