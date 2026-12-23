import { describe, expect, test } from 'vitest';
import type { StationControlDispatchTarget } from '../../../tools/station-control-policy.js';
import {
  type TaskReviewLeadPorts,
  TaskReviewLeadReader,
} from '../task-review-lead.js';

const OWNER = 'human:local:operator';
interface Lead {
  provider: string;
  slug?: string;
  delivered?: string[];
  host?: boolean;
  defaultSet?: boolean;
  boundCatalog?: boolean;
  operator?: boolean;
}
function reader(lead: Lead) {
  const target: StationControlDispatchTarget = {
    ownerId: OWNER,
    scope: { kind: 'project', id: 'project' },
    host: lead.host === true,
    remote: false,
    ownerHoldsAction: true,
  };
  const ports = {
    eventStore: {
      readSessionByThread: () => ({
        threadId: 'lead',
        provider: lead.provider,
        ...(lead.boundCatalog ? { resumeCursor: { boundCatalog: true } } : {}),
      }),
      sessionAgentPresentation: () => ({ agentDisplayName: 'Review lead' }),
      listRecentConfiguredEventsByThread: () => [
        // A later sparse configuration does not hide the start's report.
        { payload: { metadata: {} } },
        {
          payload: {
            metadata: {
              capabilityDelivery: {
                toolServers: { delivered: lead.delivered ?? [] },
              },
            },
          },
        },
      ],
      listTurnEventsByMethods: () => [],
    },
    startedEngine: () => lead.provider,
    startedMetadata: () => ({ agentSlug: lead.slug ?? 'review-lead' }),
    callerRecord: () => ({
      principal: { id: OWNER, source: 'session-owner' },
      localProjectId: 'project',
      projectIdSource: 'session-record',
      ...(lead.defaultSet ? { stationDefaultSet: true } : {}),
    }),
    target: () => target,
    isOperatorPrincipal: () => lead.operator !== false,
  } as unknown as TaskReviewLeadPorts;
  return new TaskReviewLeadReader(ports);
}

describe('whether a Task lead can answer inside a comment', () => {
  const control = ['station-control'];
  test.each<[string, Lead, boolean]>([
    [
      'an ordinary Agent, given no Station tools',
      { provider: 'claude' },
      false,
    ],
    [
      'an Agent holding only the default tool set',
      { provider: 'claude', delivered: control, defaultSet: true },
      false,
    ],
    [
      'a Claude lead with every Station tool',
      { provider: 'claude', slug: 'station', delivered: control, host: true },
      true,
    ],
    [
      'an ACP lead a full-access person started',
      { provider: 'acp', delivered: control, host: true },
      false,
    ],
    [
      'an ACP lead kept to the Task folder',
      { provider: 'acp', delivered: control },
      true,
    ],
    [
      'a full-access Codex lead on the header channel',
      { provider: 'codex', delivered: control, host: true },
      false,
    ],
    [
      'a full-access Codex lead on the bound channel',
      { provider: 'codex', delivered: control, host: true, boundCatalog: true },
      true,
    ],
    [
      'the Station Agent on Station’s own engine',
      { provider: 'station-agent', slug: 'station', host: true },
      true,
    ],
    [
      'another Agent on Station’s own engine',
      { provider: 'station-agent' },
      false,
    ],
  ])('%s', (_name, lead, expected) => {
    expect(reader(lead).canReply('lead')).toBe(expected);
  });

  test('names the Agent, not its engine', () => {
    expect(reader({ provider: 'acp' }).agentName('lead')).toBe('Review lead');
  });
});
