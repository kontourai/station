import { globSync, readFileSync } from 'node:fs';
import ts from 'typescript-api';
import { expect, test } from 'vitest';
import {
  acpInitialize,
  codexInitialize,
  copilotClientIdentity,
  museInitialize,
  nativeToolsInitialize,
  stationControlInitialize,
} from '../../provider-handshakes.js';

test.each([
  ['Codex allowance probe', () => codexInitialize().clientInfo.name, 'station'],
  ['Codex model discovery', () => codexInitialize().clientInfo.name, 'station'],
  [
    'Codex source-home operation',
    () => codexInitialize().clientInfo.name,
    'station',
  ],
  ['Codex session', () => codexInitialize(false).clientInfo.name, 'station'],
  [
    'Codex session with bound tools',
    () => codexInitialize(true).clientInfo.name,
    'station',
  ],
  ['ACP', () => acpInitialize(1, {}).clientInfo.name, 'station'],
  ['Muse discovery', () => museInitialize().clientInfo.name, 'station'],
  ['Muse session', () => museInitialize().clientInfo.name, 'station'],
  [
    'Copilot SDK',
    () => copilotClientIdentity().clientInfo.applicationName,
    'station',
  ],
  [
    'In-process Station Control',
    () => stationControlInitialize().clientInfo.name,
    'station',
  ],
  [
    'Native tools',
    () => nativeToolsInitialize().clientInfo.name,
    'station-agent',
  ],
] as const)('%s sends the Station identity', (_site, identity, expected) => {
  expect(identity()).toBe(expected);
});

const allowanceReader = 'src-server/services/connections/credential-usage.ts';
const privateAllowanceUrls = [
  'https://api.anthropic.com/api/oauth/usage',
  'https://chatgpt.com/backend-api/wham/usage',
];
const credentialExceptions = new Map([
  [allowanceReader, 'Disclosed per-account provider allowance exception'],
  [
    'src-server/providers/app-home/app-home-profiles.ts',
    'Explicit opt-in local copy for the same engine',
  ],
  [
    'src-server/providers/adapters/claude-seatbelt.ts',
    'Sign-in availability for a confined launch',
  ],
  ['src-server/security/confinement/seatbelt.ts', 'Sandbox path policy only'],
]);

const keychainExceptions = new Map([
  [
    allowanceReader,
    'Selected Claude account after per-account allowance consent',
  ],
  [
    'src-server/providers/auth/claude-auth.ts',
    'Read only the selected engine login namespace to classify sign-in',
  ],
  [
    'src-server/services/automation/repair-credentials.mjs',
    'Operator-specified Datum repair secret reference',
  ],
  [
    'packages/cli/src/commands/profile-keyring-macos.ts',
    'Station CLI profile credentials',
  ],
]);

const credentialFile =
  /(?:^|[/\\])(?:auth\.json|\.credentials\.json|\.claude\.json)$/;
const keychainCommand =
  /^\/usr\/bin\/security$|^(?:find-(?:generic|internet)-password|dump-keychain)$/;
const privateEndpoint =
  /^(?:https?:\/\/[^/\s]+\/(?:[^/\s]+\/)*(?:internal|private|undocumented)[/_.-][^\s]*(?:quota|usage|models?|unlock)|https?:\/\/cloudcode-pa\.googleapis\.com\b)|(?:^|\/)(?:backend-api\/|api\/oauth\/usage\b)/i;
const reportingModule = /(?:telemetry|logg(?:er|ing)|diagnostic|analytics)/i;

test('engine credential references stay in reviewed owners and reporting cannot import auth', () => {
  const findings: string[] = [];
  const files = [
    'src-server',
    'src-ui',
    'src-shared',
    'src-desktop',
    'packages',
    'scripts',
  ]
    .flatMap((root) =>
      globSync(`${root}/**/*.{ts,tsx,js,mjs,cjs,mts,cts}`, {
        exclude: [
          '**/node_modules/**',
          '**/dist/**',
          '**/build/**',
          '**/__tests__/**',
          '**/__test-utils__/**',
          '**/fixtures/**',
        ],
      }),
    )
    .map((file) => file.replaceAll('\\', '/'))
    .filter((file) => !/\.(?:test|spec)\.[^.]+$/.test(file))
    .sort();
  for (const file of files) {
    const source = readFileSync(file, 'utf8');
    if (reportingModule.test(file)) {
      for (const { fileName } of ts.preProcessFile(source, true, true)
        .importedFiles) {
        if (
          fileName.split('/').includes('auth') &&
          (fileName.includes('providers/auth') ||
            new URL(fileName, `file:///${file}`).pathname.startsWith(
              '/src-server/providers/auth/',
            ))
        ) {
          findings.push(`${file}: imports provider auth (${fileName})`);
        }
      }
    }
    if (
      !/auth\.json|credentials\.json|claude\.json|security|find-(?:generic|internet)-password|dump-keychain|https?:|backend-api|api\/oauth\/usage|internal/.test(
        source,
      )
    )
      continue;
    const syntax = ts.createSourceFile(file, source, ts.ScriptTarget.Latest);
    function visit(node: ts.Node) {
      if (ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node)) {
        const value = node.text;
        const forbidden =
          (credentialFile.test(value) &&
            !file.startsWith('src-server/providers/auth/') &&
            !credentialExceptions.has(file)) ||
          (keychainCommand.test(value) && !keychainExceptions.has(file)) ||
          (file === allowanceReader &&
            /^https?:/.test(value) &&
            !privateAllowanceUrls.includes(value)) ||
          (privateEndpoint.test(value) &&
            (file !== allowanceReader ||
              !privateAllowanceUrls.includes(value)));
        if (forbidden) {
          const { line } = syntax.getLineAndCharacterOfPosition(
            node.getStart(syntax),
          );
          findings.push(`${file}:${line + 1}: ${value}`);
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(syntax);
  }
  expect(findings).toEqual([]);
});
