import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { verifyProviderProtocolSchemas } from '../check-provider-protocol-schemas.mjs';

describe('observed provider protocol schema compatibility', () => {
  it('matches the checked-in ACP and Codex handler inventory', () => {
    expect(verifyProviderProtocolSchemas()).toEqual([]);
  });

  it('rejects a renamed ACP update and an unpinned Codex notification field', () => {
    const findings = verifyProviderProtocolSchemas((path: string) => {
      const text = readFileSync(path, 'utf8');
      if (path.endsWith('/acp-adapter-events.ts'))
        return text.replace(
          "case 'agent_message_chunk':",
          "case 'agent_text_chunk':",
        );
      if (path.endsWith('/codex-adapter-notifications.ts'))
        return text.replace(
          'notification.params.delta',
          'notification.params.textDelta',
        );
      return text;
    });
    expect(findings).toEqual(
      expect.arrayContaining([
        expect.stringContaining('missing handler for agent_message_chunk'),
        expect.stringContaining('unreviewed SessionUpdate agent_text_chunk'),
        expect.stringContaining(
          'item/agentMessage/delta reads unpinned field textDelta',
        ),
      ]),
    );
  });
});
