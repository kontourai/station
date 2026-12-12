import type { AgentSpec } from '@kontourai/station-contracts/agent';
import { expect, test } from 'vitest';
import { agentDefinitionFingerprint } from '../agent-definition-fingerprint.js';

function profile(instance: string): AgentSpec {
  return {
    name: 'Reviewer',
    prompt: 'Review the change.',
    tools: {
      mcpServers: ['reports'],
      mcpServerInstances: { reports: instance },
      askBeforeUse: ['mcp/reports/*'],
    },
  };
}

test('independently reviewed installations match without changing local tool bindings', () => {
  const receiver = profile('receiver-instance');
  expect(agentDefinitionFingerprint(receiver)).toBe(
    agentDefinitionFingerprint(profile('sender-instance')),
  );
  expect(receiver.tools?.mcpServerInstances).toEqual({
    reports: 'receiver-instance',
  });
});

test('a different tool, missing review or changed approval rule changes the Agent definition', () => {
  const original = profile('sender');
  const fingerprint = agentDefinitionFingerprint(original);
  for (const change of [
    { mcpServers: ['notes'] },
    { mcpServerInstances: undefined },
    { mcpServerInstances: { notes: 'receiver' } },
    { askBeforeUse: [], autoApprove: ['mcp/reports/*'] },
  ]) {
    expect(
      agentDefinitionFingerprint({
        ...original,
        tools: { ...original.tools!, ...change },
      }),
    ).not.toBe(fingerprint);
  }
});
