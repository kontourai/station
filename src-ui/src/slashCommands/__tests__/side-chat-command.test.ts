import { describe, expect, test } from 'vitest';
import {
  SIDE_CHAT_COMMAND,
  sideChatLineRefusal,
  sideChatQuestionRefusal,
} from '../side-chat-command';

describe('what a side chat may be asked', () => {
  test('a question is needed, and it may not begin with a slash', () => {
    expect(sideChatQuestionRefusal('')).toBe('Add a question after /side');
    expect(sideChatQuestionRefusal('   ')).toBe('Add a question after /side');
    expect(sideChatQuestionRefusal(' /new')).toBe(
      'A question can’t start with /',
    );
    expect(sideChatQuestionRefusal('why the /new flag?')).toBeUndefined();
  });

  test('the menu row prefixes what was typed, leaves a /side line alone, and refuses another command', () => {
    expect(SIDE_CHAT_COMMAND.prefill('')).toBe('/side ');
    expect(SIDE_CHAT_COMMAND.prefill('why?')).toBe('/side why?');
    expect(SIDE_CHAT_COMMAND.prefill('/side why?')).toBe('/side why?');
    expect(sideChatLineRefusal('')).toBeUndefined();
    expect(sideChatLineRefusal('why?')).toBeUndefined();
    expect(sideChatLineRefusal('/side why?')).toBeUndefined();
    expect(sideChatLineRefusal('/model x')).toBe(
      'A question can’t start with /',
    );
  });
});
