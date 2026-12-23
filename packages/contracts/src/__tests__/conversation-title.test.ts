import { describe, expect, test } from 'vitest';
import {
  automationRunPromptName,
  isLowContentPrompt,
  stationPromptName,
  taskReviewPromptOpening,
} from '../conversation-title.js';

describe('isLowContentPrompt', () => {
  test.each([
    'Continue',
    'continue.',
    '  CONTINUE!!  ',
    'go on',
    'Ok',
    'okay',
    'OK, go ahead!',
    'yes',
    'yes please',
    'proceed',
    'retry',
    'try again',
    'keep going',
    'next',
    'do it',
    'sure',
    'thanks',
    "let's continue",
    '👍',
    '...',
    '',
    'Continue the task from where it stopped.',
  ])('%j says nothing a title could name', (prompt) => {
    expect(isLowContentPrompt(prompt)).toBe(true);
  });

  test.each([
    'Fix dock header',
    'Fix the dock header',
    'Deploy staging',
    'Fix login',
    'hi, why does the build fail?',
    'continue the migration to pnpm',
    'Continue the task from where it stopped and add tests',
  ])('%j is content, however short', (prompt) => {
    expect(isLowContentPrompt(prompt)).toBe(false);
  });

  test('an absent prompt is low-content', () => {
    expect(isLowContentPrompt(undefined)).toBe(true);
  });
});

describe('automationRunPromptName', () => {
  test.each([
    [
      '[Station] This is a run of the automation "Stale pull requests". This message is from Station, not the person.\n\nList stale PRs.',
      'Stale pull requests',
    ],
    [
      '[Station] The automation "stale-pull-requests" is running. This message is from Station.',
      'stale-pull-requests',
    ],
  ])('names the automation a framed run prompt names', (prompt, name) => {
    expect(automationRunPromptName(prompt)).toBe(name);
  });

  test.each([
    undefined,
    '',
    'List stale pull requests',
    '[Station] The check-back you scheduled is due.',
    '[Station] The automation "" is running.',
    'Ask: [Station] The automation "quoted" is running.',
  ])('is undefined for anything else (%s)', (prompt) => {
    expect(automationRunPromptName(prompt)).toBeUndefined();
  });
});

describe('a chat opened by review comments', () => {
  test.each([
    ['Refresh the plan picker', 'Refresh the plan picker · review comments'],
    ['Say "hello"\nto guests', "Say 'hello' to guests · review comments"],
    ['  ', 'Untitled · review comments'],
  ])('is named after the Task %j', (title, name) => {
    const message = `${taskReviewPromptOpening(title)}\nThe owner asks you…`;
    expect(stationPromptName(message)).toBe(name);
  });

  test('keeps the kind in view for a long Task name', () => {
    const name = stationPromptName(taskReviewPromptOpening('word '.repeat(60)));
    expect(name).toMatch(/^word .*… · review comments$/);
    expect(Array.from(name ?? '').length).toBeLessThanOrEqual(66);
  });

  test('leaves other messages alone', () => {
    expect(
      stationPromptName('Review comments on the Task "x"'),
    ).toBeUndefined();
    expect(
      stationPromptName('[Station] This is a run of the automation "Nightly".'),
    ).toBe('Nightly');
  });
});
