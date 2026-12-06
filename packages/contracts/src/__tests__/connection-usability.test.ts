import { describe, expect, test } from 'vitest';
import {
  CONNECTION_NO_ADDRESS_MESSAGE,
  connectionUnusableReason,
  isConnectionUsable,
} from '../connection-usability.js';

describe('connection usability', () => {
  test.each([
    ['an empty address', { baseUrl: '' }],
    ['a blank address', { baseUrl: '   ' }],
    ['no address', {}],
    ['an address that is not text', { baseUrl: 8080 }],
  ])(
    'an OpenAI-compatible connection with %s cannot be used',
    (_name, config) => {
      const connection = { type: 'openai-compat', config };
      expect(isConnectionUsable(connection)).toBe(false);
      expect(connectionUnusableReason(connection)).toBe(
        CONNECTION_NO_ADDRESS_MESSAGE,
      );
    },
  );

  test('a record with no settings at all is judged as having no address', () => {
    expect(isConnectionUsable({ type: 'openai-compat' })).toBe(false);
    expect(isConnectionUsable({ type: 'openai-compat', config: null })).toBe(
      false,
    );
  });

  test('an OpenAI-compatible connection with an address can be used', () => {
    expect(
      isConnectionUsable({
        type: 'openai-compat',
        config: { baseUrl: 'http://models.example/v1' },
      }),
    ).toBe(true);
  });

  test('other connection types keep their own validation and are not judged here', () => {
    for (const type of ['ollama', 'lancedb', 'bedrock', 'anthropic']) {
      expect(isConnectionUsable({ type, config: {} })).toBe(true);
    }
  });

  test('the sentence says what to do, in plain words', () => {
    expect(CONNECTION_NO_ADDRESS_MESSAGE).toBe(
      'This connection has no server URL. Add one, turn the connection off, or delete it.',
    );
  });
});
