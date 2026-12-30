/**
 * @vitest-environment jsdom
 *
 * #685 — ambient context is delivered out-of-band, never spliced into the
 * typed message. These tests cover the send-path decision helper
 * (`ambientContextForSend`) and the context providers that feed it
 * (timezone enabled/disabled), including the `[`-prefix and
 * slash-command short-circuits.
 */
import {
  contextRegistry,
  type MessageContextProvider,
} from '@kontourai/station-sdk';
import { afterEach, describe, expect, it } from 'vitest';
import { timezoneContextProvider } from '../providers/context/TimezoneContextProvider';
import { ambientContextForSend } from '../utils/chatAmbientContext';

describe('ambientContextForSend', () => {
  it('passes the composed context through for a normal send', () => {
    expect(
      ambientContextForSend('[Timezone: America/Denver]', 'what time is it?'),
    ).toBe('[Timezone: America/Denver]');
  });

  it('returns undefined when context is disabled (null/empty composition)', () => {
    expect(ambientContextForSend(null, 'hello')).toBeUndefined();
    expect(ambientContextForSend(undefined, 'hello')).toBeUndefined();
    expect(ambientContextForSend('', 'hello')).toBeUndefined();
  });

  it('returns undefined for empty input', () => {
    expect(ambientContextForSend('[Timezone: X]', '')).toBeUndefined();
  });

  it('short-circuits `[`-prefixed input (legacy prefixed messages send untouched)', () => {
    expect(
      ambientContextForSend('[Timezone: X]', '[Timezone: Y]\nold style'),
    ).toBeUndefined();
  });

  it('short-circuits slash commands so they still route to the slash handler', () => {
    expect(ambientContextForSend('[Timezone: X]', '/mcp')).toBeUndefined();
  });
});

describe('timezone context provider feed', () => {
  afterEach(() => {
    timezoneContextProvider.enabled = true;
  });

  it('is enabled by default and yields a [Timezone: …] context', () => {
    const ctx = timezoneContextProvider.getContext();
    expect(ctx).toMatch(/^\[Timezone: .+\]$/);
    expect(ambientContextForSend(ctx, 'what time is it?')).toBe(ctx);
  });

  it('yields no context when disabled, so the send carries none', () => {
    timezoneContextProvider.enabled = false;
    expect(timezoneContextProvider.getContext()).toBeNull();
    expect(
      ambientContextForSend(timezoneContextProvider.getContext(), 'hello'),
    ).toBeUndefined();
  });
});

describe('registry composition feed', () => {
  afterEach(() => {
    for (const provider of contextRegistry.getAll())
      contextRegistry.unregister(provider.id);
    timezoneContextProvider.enabled = true;
  });

  it('offers the time zone and attached files, and nothing about the location', async () => {
    await import('../providers/context');
    expect(contextRegistry.getAll().map((provider) => provider.id)).toEqual([
      'timezone',
      'coding-files',
    ]);
  });

  it('joins enabled providers with newlines and flows through the helper', () => {
    const second: MessageContextProvider = {
      id: 'second',
      name: 'Second',
      enabled: true,
      getContext: () => '[Second: value]',
      subscribe: () => () => undefined,
    };
    contextRegistry.register(timezoneContextProvider);
    contextRegistry.register(second);
    const composed = contextRegistry.getComposedContext();
    expect(composed).toBe(
      `${timezoneContextProvider.getContext()}\n[Second: value]`,
    );
    expect(ambientContextForSend(composed, 'what time is it?')).toBe(composed);
  });
});
