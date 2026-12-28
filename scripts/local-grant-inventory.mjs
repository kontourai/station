import { resolve } from 'node:path';
import { spawnSyncBounded } from './lib/bounded-capture.mjs';

// #6019. Each entry is a ceiling on matching source lines. Remove it when
// the corresponding use is migrated. See docs/design/local-host-trust.md.
const ceilings = new Map(
  Object.entries({
    // Replace the per-boot secret and all five exchanges with pinned enrollment.
    'src-server/security/local-grant-file.ts': 7,
    // Raised from 62 and 16: the Station app's local-grant session answers
    // pairing requests and the waiting-token card as the owner in person,
    // and these routes name it to tell it apart from a paired device.
    'src-server/runtime/routes/runtime-routes.ts': 71,
    'src-server/security/pairing-route-scopes.ts': 17,
    'src-server/routes/system/auth.ts': 4,
    'packages/shared/src/windows-path-trust.ts': 1,
    'packages/contracts/src/environment-security.ts': 12,
    // Revoke legacy mints. Require live host authority on privileged requests.
    'src-server/security/runtime-request-security.ts': 17,
    'src-server/services/ssh/device-pairing-service.ts': 20,
    'src-server/services/ssh/environment-security-service.ts': 4,
    'src-server/runtime/routes/pairing-decision-authority.ts': 2,
    'src-server/runtime/routes/runtime-attention-route-options.ts': 3,
    'src-server/routes/consent/consent-native-routes.ts': 6,
    'src-server/services/consent/consent-transactions.ts': 1,
    'src-server/routes/mcp/station-control-external-client-routes.ts': 2,
    'src-server/routes/outside-agent/consent-routes.ts': 1,
    'src-server/routes/plugins/plugin-home-role-routes.ts': 3,
    'src-server/routes/plugins/plugin-host-approval-routes.ts': 3,
    'src-server/routes/plugins/plugin-person-approval.ts': 1,
    // Keep the unwired outside-host proof path disabled until replaced.
    'src-server/routes/outside-agent/host-routes.ts': 6,
    'packages/cli/src/commands/outside-host-channel.ts': 8,
    // Use dedicated CLI enrollment or a one-use browser link.
    'packages/cli/src/cli.ts': 1,
    'packages/cli/src/commands/core-api.ts': 1,
    'packages/cli/src/commands/lazy-start.ts': 1,
    'packages/cli/src/commands/local-browser.ts': 1,
    'packages/cli/src/commands/local-self-auth.ts': 20,
    'packages/cli/src/commands/profile-credentials.ts': 4,
    'packages/cli/src/commands/setup-command.ts': 1,
    // Pin at the native broker. Treat UI labels as display only.
    'src-desktop/src/lib.rs': 47,
    'src-desktop/src/local_access_watch.rs': 2,
    'src-desktop/src/tray.rs': 2,
    'src-desktop/src/desktop_companion.rs': 2,
    'src-desktop/src/service_state.rs': 2,
    'src-ui/src/core/PermissionManager.tsx': 1,
    'src-ui/src/platform/native/stationProfileStorage.ts': 1,
    'src-ui/src/platform/native/types.ts': 1,
    'src-ui/src/platform/native/useNativeConsentBroker.ts': 1,
    'src-ui/src/views/plugin-management/useWorkspaceHomeRoleGrantRequest.ts': 1,
    // Exercise enrollment in isolated homes and update the mutation target.
    'scripts/bench/conversation-continuation-bench.mjs': 4,
    'scripts/bench/server-scenario-seed.mjs': 1,
    'scripts/bench/server-scenario.mjs': 2,
    'scripts/bench/station-weight.mjs': 2,
    'scripts/run-test-mutations.mjs': 1,
    // Retain historical redaction. Refresh comments and generated help.
    'src-server/services/infra/server-log-store.ts': 1,
    'src-server/routes/browser.ts': 1,
    'src-server/security/host-operator-credential.ts': 1,
    'src-server/tools/station-docs-content.ts': 1,
    // The verification gate invokes this inventory.
    'scripts/verification-policy-gate.mjs': 2,
    // Separate session-local permission vocabulary.
    'packages/contracts/src/orchestration.ts': 2,
  }),
);

export function localGrantInventoryErrors(
  cwd = resolve(import.meta.dirname, '..'),
) {
  const result = spawnSyncBounded(
    'git',
    [
      'grep',
      '-iczE',
      'local[-_]?grant|pairing/(local-access|ui-bootstrap-mint)',
      '--',
      '*.ts',
      '*.tsx',
      '*.mts',
      '*.cts',
      '*.js',
      '*.jsx',
      '*.mjs',
      '*.cjs',
      '*.rs',
      '*.swift',
      '*.kt',
      '*.sh',
      '*.bash',
      '*.ps1',
      '*.py',
      ':!scripts/local-grant-inventory.mjs',
      ':!tests/**',
      ':!**/__tests__/**',
      ':!**/__test-utils__/**',
      ':!*.test.*',
      ':!*.spec.*',
    ],
    { cwd, encoding: 'utf8' },
  );
  if (result.error) throw result.error;
  if (result.status === 1 && !result.stderr) return [];
  if (result.status !== 0 || result.stderr) {
    throw new Error(
      `Cannot inspect local grant inventory: ${result.stderr || result.signal || result.status}`,
    );
  }
  return result.stdout
    .trimEnd()
    .split('\n')
    .flatMap((row) => {
      const [path, count] = row.split('\0');
      if (!path || !count || !/^\d+$/.test(count))
        throw new Error('Invalid grant inventory output');
      const limit = ceilings.get(path) ?? 0;
      return Number(count) > limit
        ? [
            `${path} adds legacy local grant references (${count} > ${limit}). See #6019.`,
          ]
        : [];
    });
}
