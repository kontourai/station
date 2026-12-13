import { expect, test } from 'vitest';
import { parsePluginStandingAgentTemplate } from '../plugin.js';

const template = {
  id: 'review-kit',
  version: 1,
  title: 'Review kit',
  agentId: 'reviewer',
};

test('Standing Agent templates carry only a versioned local Agent reference and title', () => {
  expect(parsePluginStandingAgentTemplate(template)).toEqual(template);
  for (const invalid of [
    { ...template, id: 'other-plugin:review-kit' },
    { ...template, agentId: 'other-plugin:reviewer' },
    { ...template, title: 'Review\nkit' },
    { ...template, version: 2 },
    { ...template, projectId: 'project-1' },
    { ...template, credentials: 'ambient' },
  ]) {
    expect(parsePluginStandingAgentTemplate(invalid)).toBeNull();
  }
});
