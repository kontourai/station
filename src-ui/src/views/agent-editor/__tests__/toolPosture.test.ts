import { mcpToolApprovalKey } from '@kontourai/station-shared/mcp-tool-selection';
import { expect, test } from 'vitest';
import { createEmptyAgentForm } from '../agentsViewUtils';
import { setToolPosture, toolPosture } from '../toolPosture';

test("the posture reads the agent's real approval and writes only the server's wildcard", () => {
  const form = createEmptyAgentForm();
  form.tools.autoApprove = [
    'docs_*',
    mcpToolApprovalKey('docs', 'find'),
    'reports_*',
  ];
  form.tools.askBeforeUse = [mcpToolApprovalKey('docs', 'send')];
  const agent = { engineId: 'claude', toolsConfig: form.tools };
  expect(toolPosture(agent, 'docs')).toBe('always');
  const draft = setToolPosture(form, 'docs', 'ask');
  expect(toolPosture({ ...agent, toolsConfig: draft.tools }, 'docs')).toBe(
    'ask',
  );
  expect(draft.tools.autoApprove).toEqual([
    mcpToolApprovalKey('docs', 'find'),
    'reports_*',
  ]);
  expect(draft.tools.askBeforeUse).toEqual([
    mcpToolApprovalKey('docs', 'send'),
    mcpToolApprovalKey('docs'),
  ]);
  expect(toolPosture(agent, 'files', 'never')).toBe('always');
  expect(toolPosture({ ...agent, engineId: 'codex' }, 'docs')).toBe('engine');
});
