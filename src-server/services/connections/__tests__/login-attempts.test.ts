import { describe, expect, test } from 'vitest';
import { LoginAttemptRegistry } from '../login-attempts.js';

const ID = 'attempt-aaaaaaaa';

describe('LoginAttemptRegistry cancellations', () => {
  test('keeps a cancellation for each namespace an attempt id was cancelled in', () => {
    const registry = new LoginAttemptRegistry();
    registry.cancel(ID, 'namespace-one');
    registry.cancel(ID, 'namespace-two');

    // Recording the second did not erase the first.
    expect(registry.isCancelled(ID, 'namespace-one')).toBe(true);
    expect(registry.isCancelled(ID, 'namespace-two')).toBe(true);
    expect(registry.isCancelled(ID, 'namespace-three')).toBe(false);
  });

  test('a scoped cancellation never cancels the same id in another namespace', () => {
    const registry = new LoginAttemptRegistry();
    registry.cancel(ID, 'namespace-one');

    expect(registry.isCancelled(ID, 'namespace-two')).toBe(false);
    expect(registry.isCancelled('attempt-bbbbbbbb', 'namespace-one')).toBe(
      false,
    );
  });

  test('an unscoped cancellation, or an unscoped read, matches any namespace', () => {
    const registry = new LoginAttemptRegistry();
    registry.cancel(ID);
    expect(registry.isCancelled(ID, 'namespace-anywhere')).toBe(true);

    const scoped = new LoginAttemptRegistry();
    scoped.cancel(ID, 'namespace-one');
    expect(scoped.isCancelled(ID)).toBe(true);
  });

  test('a cancellation is forgotten once it expires, independently per namespace', () => {
    let now = 0;
    const registry = new LoginAttemptRegistry(() => now);
    registry.cancel(ID, 'namespace-one');
    now = 10 * 60_000;
    registry.cancel(ID, 'namespace-two');
    now = 21 * 60_000;

    expect(registry.isCancelled(ID, 'namespace-one')).toBe(false);
    expect(registry.isCancelled(ID, 'namespace-two')).toBe(true);
    now = 40 * 60_000;
    expect(registry.isCancelled(ID, 'namespace-two')).toBe(false);
  });

  test('stays bounded: the oldest attempt is the one forgotten', () => {
    const registry = new LoginAttemptRegistry();
    for (let index = 0; index < 300; index++)
      registry.cancel(`attempt-${String(index).padStart(8, '0')}`, 'ns');

    expect(registry.isCancelled('attempt-00000000', 'ns')).toBe(false);
    expect(registry.isCancelled('attempt-00000299', 'ns')).toBe(true);
  });
});
