import {
  ISOLATED_REPAIR_STOP_REASONS,
  isolatedRepairStopWords,
} from '@kontourai/station-contracts/isolated-repair';
import { describe, expect, test } from 'vitest';
import { MANAGED_REPAIR_RELAY_REFUSED } from '../../../security/managed-network-exposure.js';
import { repairStop, shownDetail } from '../repair-stop.js';

describe('repairStop', () => {
  test.each([
    ['repair-credential-unavailable', 'credential'],
    ['repair-source-repository-mismatch', 'source'],
    ['repair-project-unavailable', 'source'],
    ['descriptor-relative storage inspector unavailable', 'python'],
    ['storage_admission_refused:filesystem_free_floor', 'space'],
    ['storage_admission_refused:writable_byte_budget', 'other'],
    [MANAGED_REPAIR_RELAY_REFUSED, 'policy'],
    ['repair-authority-changed', 'changed'],
    ['spawn docker ENOENT', 'docker'],
    ['command failed', 'other'],
  ])('before anything ran, %s is told as %s', (message, reason) => {
    expect(repairStop({ ran: false, error: new Error(message) })).toMatchObject(
      { ran: false, reason },
    );
  });

  test('a Docker that cannot even be asked is the cause when nothing better is known', () => {
    const stop = (message: string) =>
      repairStop({
        ran: false,
        error: new Error(message),
        dockerUnavailable: true,
      }).reason;
    expect(stop('command failed')).toBe('docker');
    expect(stop('repair-credential-unavailable')).toBe('credential');
  });

  test('once it ran, a problem with reading its result is not told as a setup problem', () => {
    expect(
      repairStop({ ran: true, error: new Error('repair-source-path-or-mode') })
        .reason,
    ).toBe('other');
  });
});

describe('shownDetail', () => {
  test.each([
    ['open /Users/me/station/secret.json failed', 'open … failed'],
    ['open C:\\Users\\me\\key.txt failed', 'open … failed'],
    ['at \\\\server\\share\\x now', 'at … now'],
    ['GET http://127.0.0.1:4711/x refused', 'GET … refused'],
    ['OPENAI_API_KEY=sk-abc rejected', 'OPENAI_API_KEY=… rejected'],
    ['authorization: Bearer abc.def rejected', 'authorization: … rejected'],
    [`capability ${'a1'.repeat(32)} unknown`, 'capability … unknown'],
    ['two\nlines\u001b[31m', 'two lines [31m'],
  ])('%s', (message, shown) => {
    expect(shownDetail(message)).toBe(shown);
  });

  test('keeps an ordinary sentence whole, drops Station’s own codes, and stays short', () => {
    expect(shownDetail('worker image or mount count mismatch')).toBe(
      'worker image or mount count mismatch',
    );
    expect(shownDetail('repair-execution-unqualified')).toBeUndefined();
    expect(shownDetail('word '.repeat(200))).toHaveLength(300);
  });
});

test('every reason reads as whole sentences, and only one that ran may have cost credits', () => {
  for (const reason of ISOLATED_REPAIR_STOP_REASONS)
    for (const ran of [false, true]) {
      const words = isolatedRepairStopWords({ ran, reason, at: '' });
      expect(words.reason).toMatch(/^[A-Z].*\.$/);
      expect(words.nextStep).toMatch(/^[A-Z].*\.$/);
      expect(words.reason.includes('may have cost credits')).toBe(ran);
      expect(words.reason.includes('nothing was spent')).toBe(!ran);
    }
});
