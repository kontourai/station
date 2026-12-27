import { describe, expect, test } from 'vitest';
import { savedAccountEnv } from '../auth/saved-account-env.js';

describe('#6857 the environment of a run on a saved account', () => {
  test('empties every login Station inherited', () => {
    expect(savedAccountEnv('codex', undefined, {}, 'linux')).toEqual({
      CODEX_ACCESS_TOKEN: '',
    });
    expect(savedAccountEnv('claude', undefined, {}, 'linux')).toEqual({
      ANTHROPIC_API_KEY: '',
      ANTHROPIC_AUTH_TOKEN: '',
      CLAUDE_CODE_OAUTH_TOKEN: '',
      CLAUDE_CODE_USE_BEDROCK: '',
      CLAUDE_CODE_USE_VERTEX: '',
      CLAUDE_CODE_USE_FOUNDRY: '',
    });
  });

  test('keeps what the connection sets', () => {
    expect(
      savedAccountEnv(
        'codex',
        { CODEX_ACCESS_TOKEN: 'configured', OTHER: 'kept' },
        { CODEX_ACCESS_TOKEN: 'inherited' },
        'linux',
      ),
    ).toEqual({ CODEX_ACCESS_TOKEN: 'configured', OTHER: 'kept' });
  });

  // Windows gives a child one spelling of a name, whichever sorts first.
  test('on Windows an inherited login spelled another way is emptied too', () => {
    const env = savedAccountEnv(
      'claude',
      undefined,
      {
        anthropic_api_key: 'inherited',
        Anthropic_Base_Url: 'https://gateway.example.test',
      },
      'win32',
    );
    expect(env).toMatchObject({
      ANTHROPIC_API_KEY: '',
      anthropic_api_key: '',
      ANTHROPIC_BASE_URL: '',
      Anthropic_Base_Url: '',
    });
  });

  test('on Windows a configured login spelled another way still counts', () => {
    const env = savedAccountEnv(
      'codex',
      { codex_access_token: 'configured' },
      { Codex_Access_Token: 'inherited' },
      'win32',
    );
    expect(new Set(Object.values(env))).toEqual(new Set(['configured']));
  });
});
