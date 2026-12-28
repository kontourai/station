import type { ConnectionSmokeFailureReason } from '@kontourai/station-contracts/tool';
import { describe, expect, test } from 'vitest';
import {
  answersEngineCheck,
  ENGINE_CHECK_REQUEST,
  engineCheckFailureWords,
} from '../engine-check-words.js';

describe('when an answer counts', () => {
  test.each([
    'STATION_SMOKE_OK',
    ' \n STATION_SMOKE_OK \t ',
    'STATION_SMOKE_OK.',
    '"STATION_SMOKE_OK"',
    '**STATION_SMOKE_OK**',
    '```\nSTATION_SMOKE_OK\n```',
    '```text\nSTATION_SMOKE_OK\n```',
    'Confirmed: STATION_SMOKE_OK',
    'STATION_SMOKE_OK confirmed.',
    'Here you go: `STATION_SMOKE_OK`',
  ])('%j passes', (answer) => {
    expect(answersEngineCheck(answer)).toBe(true);
  });

  test.each([
    ENGINE_CHECK_REQUEST,
    'You asked me to reply with exactly STATION_SMOKE_OK.',
    'Error: unknown command "STATION_SMOKE_OK"',
    'You have hit your usage limit (STATION_SMOKE_OK).',
    'Please sign in before I can say STATION_SMOKE_OK.',
    "I can't say STATION_SMOKE_OK.",
    'STATION_SMOKE_OK. By the way, your plan ends today.',
    'STATION_SMOKE_OK\nWhat shall we do next?',
    `STATION_SMOKE_OK ${'and so on '.repeat(20)}`,
    'STATION_SMOKE_OKAY',
    'The connection appears to be healthy.',
  ])('%j proves nothing', (answer) => {
    expect(answersEngineCheck(answer)).toBe(false);
  });
});

describe('what a failed check says', () => {
  const REASONS: Record<ConnectionSmokeFailureReason, string> = {
    'unexpected-response':
      'Kiro CLI answered, but not the way Station expected. It may still work. Check again, or start a chat with it.',
    'empty-response':
      'Kiro CLI sent an empty answer. Choose another model under Models, or check again.',
    timeout:
      "Kiro CLI didn't answer within 45 seconds. Check again; the first start can take longer.",
    'start-failed':
      "Kiro CLI didn't start. Look at its settings under Advanced, then check again.",
    'turn-failed':
      "Kiro CLI couldn't answer. Check again, or look at its settings under Advanced.",
    cancelled: 'The check was stopped before Kiro CLI answered. Check again.',
    'cleanup-failed':
      "Kiro CLI answered, but the test chat didn't close properly. Chats still work.",
    disabled: 'Kiro CLI is turned off. Turn it on, then check again.',
    'missing-prerequisites':
      "Kiro CLI isn't set up yet. Finish its setup, then check again.",
    'unsupported-runtime':
      "Station can't check Kiro CLI this way. Start a chat with it to try it.",
    unknown:
      "The check didn't work, so it says nothing about Kiro CLI. Check again.",
  };
  test.each(Object.entries(REASONS))('%s', (reasonCode, words) => {
    const said = engineCheckFailureWords('Kiro CLI', {
      reasonCode: reasonCode as ConnectionSmokeFailureReason,
      timeoutMs: 45_000,
    });
    expect(said).toBe(words);
    expect(said).not.toMatch(/smoke|runtime|\b(?:a|the|one).turn\b|receipt/i);
  });

  test('a sign-in, a limit and a message not taken are named', () => {
    const say = (more: object) =>
      engineCheckFailureWords('Kiro CLI', {
        reasonCode: 'turn-failed',
        ...more,
      });
    expect(say({ cause: 'auth' })).toBe(
      'Kiro CLI needs you to sign in. Sign in, then check again.',
    );
    expect(say({ cause: 'limit' })).toBe(
      'Kiro CLI has reached its usage limit. Check again once it is available.',
    );
    expect(say({ notTaken: true })).toBe(
      "Kiro CLI didn't take the message. Check again.",
    );
  });

  test('a test chat that would not close says why the check failed first', () => {
    expect(
      engineCheckFailureWords('Kiro CLI', {
        reasonCode: 'cleanup-failed',
        first: { reasonCode: 'empty-response' },
      }),
    ).toBe(REASONS['empty-response']);
  });
});
