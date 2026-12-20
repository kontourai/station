/**
 * What an engine cannot deliver of an Agent's profile, as an execution
 * override reads it. #6067 gave Muse and the Copilot SDK one tool delivery
 * (a chat's default Station tools), which is not delivery of an Agent's own
 * tool servers or of a tool selection.
 */
import { expect, test } from 'vitest';
import { unsupportedAgentProfileCapabilities } from '../agent-profile-capabilities.js';

const unsupported = (engineId: string) =>
  unsupportedAgentProfileCapabilities(engineId, {
    id: engineId,
    type: engineId,
    config: { engineId },
  } as never);

test.each(['muse', 'copilot-sdk'])(
  "%s still cannot deliver an Agent's tool servers or tool selection",
  (engineId) => {
    expect(unsupported(engineId)).toEqual(
      expect.arrayContaining(['toolServers', 'toolSelection']),
    );
  },
);

test('engines that deliver authored tool servers are not reported, and ACP still has no tool selection', () => {
  for (const engineId of ['claude', 'codex']) {
    expect(unsupported(engineId)).not.toContain('toolServers');
    expect(unsupported(engineId)).not.toContain('toolSelection');
  }
  expect(unsupported('acp')).not.toContain('toolServers');
  expect(unsupported('acp')).toContain('toolSelection');
});
