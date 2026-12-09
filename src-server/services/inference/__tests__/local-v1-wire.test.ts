import { expect, test } from 'vitest';
import {
  gatewayEnd,
  gatewayResponse,
  parseGatewayRequest,
} from '../local-v1-wire.js';

const identity = { id: 'turn', model: 'connection:model', created: 123 };
const messages = [{ role: 'user', content: 'question' }];

test('translates Anthropic system blocks and leaves the text-only contract explicit', () => {
  expect(
    parseGatewayRequest('anthropic', {
      model: identity.model,
      messages,
      max_tokens: 50,
      system: [
        { type: 'text', text: 'first ' },
        { type: 'text', text: 'second' },
      ],
    }),
  ).toMatchObject({
    messages: [{ role: 'system', content: 'first second' }, ...messages],
    maxTokens: 50,
  });
  expect(
    parseGatewayRequest('anthropic', {
      model: identity.model,
      messages: [{ role: 'user', content: [{ type: 'image', source: 'x' }] }],
      max_tokens: 50,
    }),
  ).toBeUndefined();
  expect(
    parseGatewayRequest('openai', {
      model: identity.model,
      messages,
      max_tokens: 30,
      max_completion_tokens: 50,
    }),
  ).toBeUndefined();
});

test('maps the output limit and preserves missing token observations', () => {
  const finish = { reason: 'length', usage: { outputTokens: 30 } };
  expect(
    gatewayResponse('anthropic', identity, 'answer', finish),
  ).toMatchObject({
    stop_reason: 'max_tokens',
    usage: { input_tokens: null, output_tokens: 30 },
  });
  const frames = gatewayEnd('openai', identity, finish, true);
  expect(JSON.parse(frames[1].data)).toMatchObject({
    choices: [],
    usage: { prompt_tokens: null, completion_tokens: 30, total_tokens: null },
  });
  expect(frames[2].data).toBe('[DONE]');
});
