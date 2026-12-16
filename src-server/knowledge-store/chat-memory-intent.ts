import {
  isSecretField,
  redactSecrets,
} from '@kontourai/station-shared/redaction';
import type { ChatDraftSource } from './memory-draft.js';
import { isMemoryDraftText } from './memory-review.js';

interface ChatMemoryIntent {
  kind: ChatDraftSource['kind'];
  topic: string;
  value: string;
}

const personalFact = /^my ([\p{L}][\p{L}\p{N} _-]{0,79}?) is (.+)$/iu;
const personalUpdate = /^update my ([\p{L}][\p{L}\p{N} _-]{0,79}?) to (.+)$/iu;

// Apply these exclusions before parsing either the explicit or conversational form.
const sensitive =
  /\b(?:pin|passcode|otp|totp|mfa|2fa|seed[ _-]phrase|(?:recovery|backup|pairing|security|door|unlock|verification|auth(?:entication)?|access|login|sign[ -]?in|one[ -]?time)[ _-]?(?:code|password)s?)\b/iu;
const restricted =
  /\b(?:(?:do not|don['\u2019]t|never|stop|avoid) (?:sav(?:e|ing)|stor(?:e|ing)|remember(?:ing)?|record(?:ing)?|keep(?:ing)?|learn(?:ing)?)|(?:do not|don['\u2019]t|never) (?:put|add|write|commit) .{0,60}memory|forget (?:this|that|it|my|about)|off the record|this (?:chat|conversation|session|thread|turn|time|task|project)|just (?:once|for)|for (?:now|today|tonight|the next|this week|this month)|temporarily|(?:today|tonight) only|only (?:for|today|until))\b/iu;

// Accept a single, deliberate statement. Never infer a lasting preference from
// ordinary conversation or from quoted instructions elsewhere in the turn.
export function chatMemoryIntent(text: string): ChatMemoryIntent | undefined {
  if (
    text.length > 2093 ||
    !/^(?:please )?(?:remember\b|from now on, |actually, |correction: |update my )/i.test(
      text,
    ) ||
    !isMemoryDraftText(text) ||
    isSecretField(text) ||
    /[\r\n\u2028\u2029]/u.test(text) ||
    sensitive.test(text.replace(/[_-]+/g, ' ')) ||
    restricted.test(text.replace(/\s+/g, ' ')) ||
    redactSecrets(text) !== text
  )
    return;

  const explicit =
    /^Remember: ([^=\r\n\u2028\u2029]{1,80}) = (.{1,2000})$/u.exec(text);
  if (explicit) {
    const topic = explicit[1]!.trim();
    const value = explicit[2]!.trim();
    if (
      topic &&
      value &&
      topic.length <= 80 &&
      value.length <= 2000 &&
      !isSecretField(topic)
    )
      return { kind: 'fact', topic, value };
    return;
  }

  const line = text
    .trimEnd()
    .replace(/^(?:please )/i, '')
    .replace(/[.!]$/, '')
    .trimEnd();
  if (line.length > 400 || /[?`"\u201c\u201d]|[.!](?:\s|$)/u.test(line)) return;

  const remember = /^remember (?:that )?(.+)$/iu.exec(line)?.[1];
  const correction = /^(?:actually, |correction: )(.+)$/iu.exec(line)?.[1];
  const statement = remember ?? correction;
  const fact = statement
    ? personalFact.exec(statement)
    : personalUpdate.exec(line);
  if (fact) {
    const topic = fact[1]!.trim();
    const value = fact[2]!.replace(/^now /i, '').trim();
    if (value && !isSecretField(topic))
      return { kind: remember ? 'fact' : 'correction', topic, value };
    return;
  }
  const preference =
    remember && /^I prefer (.+)$/iu.exec(remember)?.[1]?.trim();
  if (preference)
    return { kind: 'preference', topic: 'Preference', value: preference };
  const instruction = remember
    ? /^to (.+)$/iu.exec(remember)?.[1]
    : /^from now on, (?:please )?(.+)$/iu.exec(line)?.[1];
  if (
    instruction &&
    /^[\p{L}][\p{L}\u2019-]*\s+\S/u.test(instruction) &&
    !/^(?:I|we|my|can|could|would|will|should|is|are|what|why|when|how)\b/i.test(
      instruction,
    )
  )
    return { kind: 'routine', topic: 'Routine', value: instruction };
}
