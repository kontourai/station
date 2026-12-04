import type { ConnectionPreSaveCheck } from '@kontourai/station-contracts/tool';
import { describe, expect, test, vi } from 'vitest';
import {
  checkErrorWords,
  checkRefusalWords,
  deleteRefusalWords,
  saveRefusalWords,
} from '../views/providers/provider-check-words';

vi.mock('@kontourai/station-sdk', async () => ({
  ConnectionCheckUnsupportedError: class extends Error {},
  StationHttpError: (
    await vi.importActual<typeof import('@kontourai/station-sdk/client')>(
      '@kontourai/station-sdk/client',
    )
  ).StationHttpError,
}));

import {
  ConnectionCheckUnsupportedError,
  StationHttpError,
} from '@kontourai/station-sdk';

function check(
  status: ConnectionPreSaveCheck['status'],
  reason?: string,
): ConnectionPreSaveCheck {
  return {
    status,
    checkedAt: 'now',
    models: [],
    testMessage: 'not-sent',
    ...(reason ? { reason } : {}),
  };
}

const subject = { name: 'Z.AI Coding Plan', address: 'https://api.z.ai/v4' };

describe('one sentence for one situation', () => {
  test('a refused key names the provider, quotes a short reason and the hint, and ends with what was not saved', () => {
    expect(
      checkRefusalWords(check('failed', 'invalid api key'), {
        ...subject,
        hint: 'Check that it is a Coding Plan key.',
      }),
    ).toBe(
      'Z.AI Coding Plan refused the key. It said: "invalid api key". Check that it is a Coding Plan key. Nothing was saved.',
    );
  });

  test('a reason that is long, multi-line or structured is not quoted', () => {
    for (const reason of ['x'.repeat(121), 'a\nb', '{"code":1}']) {
      expect(checkRefusalWords(check('failed', reason), subject)).toBe(
        'Z.AI Coding Plan refused the key. Nothing was saved.',
      );
    }
  });

  test('an unreachable provider names where Station tried, and a keyless one stops at the address', () => {
    expect(checkRefusalWords(check('unreachable'), subject)).toBe(
      'Station could not reach https://api.z.ai/v4, so it could not check the key. Nothing was saved.',
    );
    expect(
      checkRefusalWords(check('unreachable'), {
        name: 'Ollama',
        address: 'http://localhost:11434',
        keyless: true,
      }),
    ).toBe(
      'Station could not reach http://localhost:11434. Nothing was saved.',
    );
    // No address to name: the provider is named.
    expect(
      checkRefusalWords(check('unreachable'), { name: 'Gemini API' }),
    ).toContain('Station could not reach Gemini API,');
  });

  test('a provider that lists no models says what to add and where', () => {
    expect(checkRefusalWords(check('catalog-unavailable'), subject)).toBe(
      'Z.AI Coding Plan lists no models, so Station could not tell if the key works. Add a default model under Advanced and check again. Nothing was saved.',
    );
  });

  test('a provider whose list Station hid says so and what to do, never that it lists no models', () => {
    const hidden = {
      ...check('catalog-unavailable'),
      reason:
        "The provider's model list repeated the key, so Station hid it. Enter a default model to finish.",
      modelListHidden: true as const,
    };
    expect(checkRefusalWords(hidden, subject)).toBe(
      "The provider's model list repeated the key, so Station hid it. Enter a default model to finish. Nothing was saved.",
    );
    expect(checkRefusalWords(hidden, subject)).not.toMatch(/lists no models/);
  });

  test('a save the Station refused is its refusal of the save, in three words for three situations', () => {
    const refused = new Error('Name is required');
    expect(saveRefusalWords(refused, { name: 'Z.AI', change: 'new' })).toBe(
      'Station refused to save Z.AI. It said: "Name is required". Nothing was saved.',
    );
    expect(saveRefusalWords(refused, { name: 'Z.AI', change: 'edit' })).toBe(
      'Station refused to save the changes to Z.AI. It said: "Name is required". Your saved settings are unchanged.',
    );
    expect(saveRefusalWords(refused, { name: 'Z.AI', change: 'key' })).toBe(
      'Station didn\'t save the new key. It said: "Name is required". The previous key is still in use.',
    );
  });

  test('a save refusal that is not one short line drops the quotation and keeps the rest', () => {
    for (const reason of ['', 'x'.repeat(121), 'two\nlines', 'has {braces}']) {
      expect(
        saveRefusalWords(new Error(reason), { name: 'Z.AI', change: 'key' }),
      ).toBe(
        "Station didn't save the new key. The previous key is still in use.",
      );
    }
  });

  test('a save refusal that mentions fetch is never worded as an unreachable Station or a refused key', () => {
    const words = saveRefusalWords(
      new Error('fetch failed while validating provider settings'),
      { name: 'Z.AI', change: 'new' },
    );
    expect(words).not.toContain('Could not reach Station');
    expect(words).not.toContain('refused the key');
  });

  test('a check that threw is worded by the shared failure words and ends the same way', () => {
    expect(checkErrorWords(new Error('Something broke'))).toMatch(
      / Nothing was saved\.$/,
    );
    expect(checkErrorWords(new ConnectionCheckUnsupportedError())).toBe(
      'This Station needs updating before it can check a provider this way. Nothing was saved.',
    );
  });

  test('a delete refusal quotes only a marked refusal, and an unmarked failure is never quoted', () => {
    expect(
      deleteRefusalWords(
        'Z.AI',
        new StationHttpError(400, 'In use by a chat', { persisted: false }),
      ),
    ).toBe(
      'Station didn\'t delete Z.AI. It said: "In use by a chat". The provider is still set up.',
    );
    for (const failure of [
      new StationHttpError(500, 'Station could not confirm the delete.'),
      new StationHttpError(400, 'Unmarked 4xx'),
      new TypeError('fetch failed'),
      undefined,
    ]) {
      expect(deleteRefusalWords('Z.AI', failure)).toBe(
        "Station didn't delete Z.AI. The provider is still set up.",
      );
    }
  });

  test('a quoted reason has paths and credential markers scrubbed first', () => {
    const words = deleteRefusalWords(
      'Z.AI',
      new StationHttpError(
        500,
        'ENOENT /home/someone/station/providers.json C:\\Users\\someone\\providers.json apiKey=sk-secretsecretsecret123',
        { persisted: false },
      ),
    );
    expect(words).not.toContain('someone');
    expect(words).not.toContain('providers.json');
    expect(words).not.toContain('sk-secretsecret');
    expect(words).toContain("Station didn't delete Z.AI.");
  });
});
