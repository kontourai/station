import { answeredByAnotherModel } from '@kontourai/station-shared/model-names';
import { describe, expect, it } from 'vitest';

describe('answeredByAnotherModel', () => {
  it.each([
    ['opus', 'claude-opus-5-6'],
    ['opus[1m]', 'claude-opus-5-6'],
    ['sonnet', 'claude-3-5-sonnet-20241022'],
    ['claude-opus-5', 'claude-opus-5-6'],
    ['claude-sonnet-4-5', 'claude-sonnet-4-5-20250929'],
    ['anthropic/claude-sonnet-4.5', 'claude-sonnet-4-5'],
    ['us.anthropic.claude-sonnet-4-5-20250929-v1:0', 'claude-sonnet-4-5'],
    ['gpt-5.2', 'gpt-5.2-2026-03-01'],
    ['zai-coding-plan/GLM-5.4', 'glm-5.4'],
    ['llama3.1', 'llama3.1:latest'],
  ])('reads %s and %s as one model', (asked, answered) => {
    expect(answeredByAnotherModel(asked, answered)).toBe(false);
  });

  it.each([
    ['opus', 'claude-sonnet-5-6'],
    ['claude-opus-5-6', 'claude-opus-5'],
    ['claude-opus-5-6', 'claude-sonnet-5-6'],
    ['gpt-5', 'gpt-5-mini'],
    ['gpt-4', 'gpt-4o'],
  ])('tells %s from %s', (asked, answered) => {
    expect(answeredByAnotherModel(asked, answered)).toBe(true);
  });

  it.each([
    ['default', 'claude-opus-5-6'],
    ['opusplan', 'claude-sonnet-5-6'],
    ['our-prod-deployment', 'gpt-5.2'],
    ['claude-opus-5-6', 'router-a'],
    ['', 'claude-opus-5-6'],
  ])('claims nothing about %s and %s', (asked, answered) => {
    expect(answeredByAnotherModel(asked, answered)).toBe(false);
  });
});
