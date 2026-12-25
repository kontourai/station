import { managedEngineEnvironmentLocked } from '../../security/managed-engine-limits.js';

/**
 * Variables an engine obeys ahead of the login in its config home. Claude Code
 * 2.1.357 sent each of these instead of the saved login, and so did Codex
 * 0.180.0 with its one. Codex app-server does not read `OPENAI_API_KEY` or
 * `CODEX_API_KEY` (see `launch-credential.ts`).
 */
export const ENGINE_LOGIN_ENV = {
  claude: [
    'ANTHROPIC_API_KEY',
    'ANTHROPIC_AUTH_TOKEN',
    'CLAUDE_CODE_OAUTH_TOKEN',
  ],
  codex: ['CODEX_ACCESS_TOKEN'],
} as const;

/** Switches that send Claude to a cloud account instead of any login. */
const CLAUDE_CLOUD_ENV = [
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
  'CLAUDE_CODE_USE_FOUNDRY',
];

/**
 * #6857: what a run on a saved account puts over Station's own environment, so
 * that it uses the account the person picked and not a login Station happened
 * to inherit. An empty value reads as "not set" to both engines.
 *
 * Belongs under the connection's and the profile's settings: a credential
 * somebody saved there on purpose still counts. The default account gets none
 * of this, because it is whatever the engine uses on this computer. Neither
 * does an environment an administrator locked, which is theirs to decide.
 */
export function savedAccountEnv(
  engine: keyof typeof ENGINE_LOGIN_ENV,
  inherited: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  if (managedEngineEnvironmentLocked(engine)) return {};
  const names: string[] = [...ENGINE_LOGIN_ENV[engine]];
  if (engine === 'claude') {
    names.push(...CLAUDE_CLOUD_ENV);
    // A gateway inherited with its own key is where that key belongs. The
    // saved login must not be sent there in its place.
    if (inherited.ANTHROPIC_API_KEY || inherited.ANTHROPIC_AUTH_TOKEN)
      names.push('ANTHROPIC_BASE_URL');
  }
  return Object.fromEntries(names.map((name) => [name, '']));
}
