import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, test } from 'vitest';
import { scaleLivenessMs } from '../lib/liveness-scale.mjs';

/**
 * station#2299: this proof used to read every required source with a bare
 * `readFileSync`, so one retired file (`CodingLayout.tsx`) aborted the whole
 * run with an uncaught ENOENT before a single guardrail was evaluated — and
 * nothing noticed, because the aggregate never got to print a verdict.
 *
 * `repo-guardrail-source.test.ts` already covers the reader in isolation with
 * an injected `readSource`. That is exactly the coverage that let the defect
 * exist: the helper was correct and 297 call sites did not use it. These tests
 * therefore execute the real script as a child process and assert its real
 * exit status, which is the only thing that was ever actually broken.
 *
 * The script resolves every guardrail source as `../<path>` relative to its own
 * module URL, so a copy placed in a directory at repo-root depth resolves the
 * same tree. That keeps the negative mutation entirely inside a temporary
 * directory — the shared worktree is never mutated, which matters because this
 * checkout has concurrent writers.
 */

const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
const scriptPath = join(repoRoot, 'scripts/proof-repo-guardrails.mjs');
const temporaryRoots: string[] = [];

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) {
    rmSync(root, { force: true, recursive: true });
  }
});

/**
 * Copies the proof into a sibling directory of `scripts/` so its `../` reads
 * still resolve against the repo root, rewriting only its sibling-module
 * imports and its baseline path. `mutate` may then patch the copy's source.
 */
function runProofCopy(
  mutate: (source: string) => string = (source) => source,
  queryRetryMutation?: { path: string; mutate: (source: string) => string },
  mutateSchedulerJobDialogStore?: (source: string) => string,
) {
  const root = join(repoRoot, `.proof-guardrails-negative-${process.pid}`);
  rmSync(root, { force: true, recursive: true });
  mkdirSync(root, { recursive: true });
  temporaryRoots.push(root);

  // Only the sibling-module import specifiers are rewritten. A blanket
  // replace would also corrupt any assertion string literal that quotes
  // `from './...'` as expected source text.
  let source = readFileSync(scriptPath, 'utf8');
  for (const siblingModule of [
    'ci-workflow-governance.mjs',
    'repo-guardrail-source.mjs',
    'route-error-egress-gate.mjs',
    'lib/ratchet-utils.mjs',
  ]) {
    source = source.replace(
      `from './${siblingModule}'`,
      `from '../scripts/${siblingModule}'`,
    );
  }
  const baselineRewrite = source.replace(
    "readRequiredJson('./proof-repo-guardrails-baseline.json')",
    "readRequiredJson('../scripts/proof-repo-guardrails-baseline.json')",
  );
  // Guard the rewrite itself: if this anchor ever stops matching, the copy
  // silently loses its baseline and every case below fails for the wrong
  // reason.
  if (baselineRewrite === source) {
    throw new Error(
      'baseline path rewrite did not match; update the anchor in this test',
    );
  }
  source = baselineRewrite;

  if (queryRetryMutation) {
    const filename = basename(queryRetryMutation.path);
    writeFileSync(
      join(root, filename),
      queryRetryMutation.mutate(
        readFileSync(join(repoRoot, queryRetryMutation.path), 'utf8'),
      ),
    );
    const sourcePathRewrite = source.replace(
      `'../${queryRetryMutation.path}'`,
      `'./${filename}'`,
    );
    if (sourcePathRewrite === source) {
      throw new Error(
        `${filename} path rewrite did not match; update the anchor in this test`,
      );
    }
    source = sourcePathRewrite;
  }

  if (mutateSchedulerJobDialogStore) {
    writeFileSync(
      join(root, 'scheduler-job-dialog-store.ts'),
      mutateSchedulerJobDialogStore(
        readFileSync(
          join(repoRoot, 'src-ui/src/contexts/scheduler-job-dialog-store.ts'),
          'utf8',
        ),
      ),
    );
    const sourcePathRewrite = source.replace(
      "'../src-ui/src/contexts/scheduler-job-dialog-store.ts'",
      "'./scheduler-job-dialog-store.ts'",
    );
    if (sourcePathRewrite === source) {
      throw new Error(
        'scheduler job dialog store path rewrite did not match; update the anchor in this test',
      );
    }
    source = sourcePathRewrite;
  }

  const copy = join(root, 'proof-repo-guardrails.mjs');
  // The copy is ESM resolved from inside the repo, so node_modules is found by
  // the usual upward lookup; nothing else needs to be staged.
  writeFileSync(copy, mutate(source));

  const result = spawnSync(process.execPath, [copy], {
    cwd: repoRoot,
    encoding: 'utf8',
    windowsHide: true,
  });
  return {
    status: result.status,
    output: `${result.stdout ?? ''}${result.stderr ?? ''}`,
  };
}

describe('proof:repo-guardrails fails closed on a missing source', () => {
  test('MonitoringView retains the shared session diagnostics query', () => {
    const { status, output } = runProofCopy(undefined, {
      path: 'src-ui/src/views/MonitoringView.tsx',
      mutate: (source) => {
        expect(source.split('useOrchestrationSessionsQuery')).toHaveLength(3);
        return source.replaceAll(
          'useOrchestrationSessionsQuery',
          'retiredSessionQuery',
        );
      },
    });
    expect(output).toContain(
      'MonitoringView must use the shared session diagnostics query.',
    );
    expect(output).not.toContain('Missing required guardrail source');
    expect(status).toBe(1);
  });

  test('positive control: the unmutated proof passes', () => {
    const { status, output } = runProofCopy();

    // station#3879 restored this to a real verdict. It had been loosened to
    // `passed|failed` and `[0, 1]` to get main green past ~20 stale
    // prompt-era findings — which left the aggregator unable to report
    // anything anyone would read: it passed whether the proof passed or
    // failed, so new drift would land silently and look like coverage. The
    // findings are dispositioned; the control asserts the verdict again.
    expect(output).toContain('Repo guardrail proof passed');
    expect(status).toBe(0);
    expect(output).not.toMatch(/(?:node:fs|at readFileSync|uncaught)/i);
  });

  test.each([
    [
      'src-ui/src/hooks/useToolApproval.ts',
      'return useApprovalAnswering(apiBase);',
      'return undefined;',
      'useToolApproval must delegate to the shared approval owner.',
    ],
    ...['submitToolApproval', 'respondToRequest'].map((helper) => [
      'src-ui/src/components/conversation/useApprovalAnswering.ts',
      helper,
      `retired${helper}`,
      `useApprovalAnswering must use shared SDK helper ${helper}.`,
    ]),
    ...[
      ['useToolApproval', 'src-ui/src/hooks/useToolApproval.ts'],
      [
        'useApprovalAnswering',
        'src-ui/src/components/conversation/useApprovalAnswering.ts',
      ],
    ].map(([name, path]) => [
      path,
      `export function ${name}(apiBase: string) {`,
      `export function ${name}(apiBase: string) {\n  void fetch('/api/approval');`,
      `${name} must not issue raw fetch() calls.`,
    ]),
  ])(
    'approval ownership rejects a broken boundary: %s / %s',
    (path, before, after, finding) => {
      const { status, output } = runProofCopy(undefined, {
        path,
        mutate: (source) => {
          expect(source).toContain(before);
          return source.replaceAll(before, after);
        },
      });
      expect(output).toContain(finding);
      expect(output).not.toContain('Missing required guardrail source');
      expect(output).toContain('Repo guardrail proof failed');
      expect(status).toBe(1);
    },
  );

  // Agent writes moved from AgentsContext to the editor, out of the startup
  // bundle. The import stays in each case, so only the call decides.
  test.each([
    ...[
      'useCreateAgentDetailedMutation',
      'useUpdateAgentMutation',
      'useDeleteAgentMutation',
    ].map((hook) => [
      'src-ui/src/views/agent-editor/useAgentsViewModel.ts',
      `= ${hook}({`,
      '= useLocalAgentWrite({',
      `Agent editor must call ${hook} from @kontourai/station-sdk.`,
    ]),
    [
      'src-ui/src/views/agent-editor/useAgentsViewModel.ts',
      '  const catalog = useAgentsQuery();',
      "  const catalog = useAgentsQuery();\n  void fetch('/api/agents');",
      'Agent editor must not issue raw fetch() calls.',
    ],
    [
      'src-ui/src/contexts/AgentsContext.tsx',
      'export function useAgents(): AgentData[] {',
      "export function useAgents(): AgentData[] {\n  void fetch('/api/agents');",
      'AgentsContext must not issue raw fetch() calls.',
    ],
  ])(
    'Agent reads and writes reject a bypass of the SDK: %s / %s',
    (path, before, after, finding) => {
      const { status, output } = runProofCopy(undefined, {
        path,
        mutate: (source) => {
          expect(source.split(before)).toHaveLength(2);
          return source.replace(before, after);
        },
      });
      expect(output).toContain(finding);
      expect(output.match(/^- /gm)).toHaveLength(1);
      expect(output).not.toContain('Missing required guardrail source');
      expect(status).toBe(1);
    },
  );

  test('the scheduler dialog DTO owner must retain its contract import', () => {
    const { status, output } = runProofCopy(undefined, undefined, (source) => {
      const requiredImport =
        "import type { SchedulerJob } from '@kontourai/station-contracts/scheduler';";
      expect(source.split(requiredImport)).toHaveLength(2);
      return source.replace(requiredImport, '');
    });

    expect(output).toContain(
      './scheduler-job-dialog-store.ts must import contract types from @kontourai/station-contracts/scheduler.',
    );
    expect(output).toContain('Repo guardrail proof failed');
    expect(output).not.toContain('Missing required guardrail source');
    expect(status).toBe(1);
  });

  test.each([
    [
      'IntegrationsView',
      'src-ui/src/views/IntegrationsView.tsx',
      'onClick={() => void list.refetch()}',
      "onClick={() => void fetch('/api/integrations')}",
    ],
    [
      'KnowledgeConnectionView',
      'src-ui/src/views/KnowledgeConnectionView.tsx',
      'void connectionsQuery.refetch();',
      "void fetch('/api/connections');",
    ],
    [
      'AgentConnectionView',
      'src-ui/src/views/AgentConnectionView.tsx',
      'void refetchRuntime();',
      "void fetch('/api/connections');",
    ],
    [
      'EnginesPage',
      'src-ui/src/views/engines/EnginesPage.tsx',
      '<Button size="sm" onClick={() => void connections.refetch()}>',
      `<Button size="sm" onClick={() => void fetch('/api/connections')}>`,
    ],
    [
      'KnowledgeConnectionView',
      'src-ui/src/views/KnowledgeConnectionView.tsx',
      'void connectionsQuery.refetch();',
      "void globalThis.fetch ('/api/knowledge');",
    ],
    [
      'InsightsDashboard',
      'src-ui/src/components/monitoring/InsightsDashboard.tsx',
      'onClick={() => void refetch()}',
      "onClick={() => void fetch('/api/monitoring/events')}",
    ],
    [
      'KnowledgeConnectionView',
      'src-ui/src/views/KnowledgeConnectionView.tsx',
      'void connectionsQuery.refetch();',
      "void fetch('/api/connections');",
    ],
    [
      'SessionPickerModal',
      'src-ui/src/components/modals/SessionPickerModal.tsx',
      'void inventoryQuery.refetch();',
      "void fetch ('/api/conversations');",
    ],
    [
      'ProjectSettingsView',
      'src-ui/src/views/ProjectSettingsView.tsx',
      'onClick={() => void repository.refetch()}',
      "onClick={() => void fetch('/api/repository')}",
    ],
    [
      'KnowledgeConnectionView',
      'src-ui/src/views/KnowledgeConnectionView.tsx',
      'void connectionsQuery.refetch();',
      "void fetch('/api/connections');",
    ],
    [
      'PluginManagementView',
      'src-ui/src/views/PluginManagementView.tsx',
      'onClick={() => void updateCheck.refetch()}',
      "onClick={() => void globalThis.fetch ('/api/plugins')}",
    ],
  ])(
    '%s distinguishes raw fetch from SDK query refetch',
    (name, path, retry, rawFetch) => {
      const { status, output } = runProofCopy(undefined, {
        path,
        mutate: (source) => {
          const mutated = source.replace(retry, rawFetch);
          if (mutated === source) {
            throw new Error(
              'negative mutation did not find the refetch callback',
            );
          }
          return mutated;
        },
      });

      expect(output).toContain(`${name} must not issue raw fetch() calls.`);
      expect(output).toContain('Repo guardrail proof failed');
      expect(status).toBe(1);
    },
    scaleLivenessMs(30_000),
  );

  test('Push must call its imported registration owner', () => {
    const { status, output } = runProofCopy(undefined, {
      path: 'src-ui/src/hooks/usePushNotifications.ts',
      mutate: (source) => {
        const call = 'return syncBrowserPushSubscription({';
        expect(source).toContain(call);
        return source.replace(call, 'return retiredRegistration({');
      },
    });
    expect(output).toContain(
      'usePushNotifications must call syncBrowserPushSubscription from ./web-push-browser-registration.',
    );
    expect(status).toBe(1);
  });

  test('the sync path must still confirm through its own helper', () => {
    const { status, output } = runProofCopy(undefined, {
      path: 'src-ui/src/hooks/web-push-browser-registration.ts',
      mutate: (source) => {
        const call =
          'await confirmBrowserPushRegistration(owner, subscription)';
        expect(source).toContain(call);
        return source.replace(call, 'await Promise.resolve()');
      },
    });
    expect(output).toContain(
      'Web Push browser registration must define and call confirmBrowserPushRegistration.',
    );
    expect(output).toContain('Repo guardrail proof failed');
    expect(status).toBe(1);
  });

  test.each([
    [
      'confirmBrowserPushRegistration',
      'await confirmBrowserPushRegistration(owner, subscription);',
      `{
        const confirmBrowserPushRegistration = async () => {};
        await confirmBrowserPushRegistration(owner, subscription);
      }`,
    ],
    [
      'removeBrowserPushSubscription',
      'await removeBrowserPushSubscription(subscription, owner, owners);',
      '// await removeBrowserPushSubscription(subscription, owner, owners);',
    ],
  ])(
    'Web Push sync must await the local %s',
    (helper, call, replacement) => {
      const { status, output } = runProofCopy(undefined, {
        path: 'src-ui/src/hooks/web-push-browser-registration.ts',
        mutate: (source) => {
          expect(source).toContain(call);
          return source.replace(call, replacement);
        },
      });
      expect(output).toContain(
        `syncBrowserPushSubscription must await its local ${helper}.`,
      );
      expect(output).toContain('Repo guardrail proof failed');
      expect(status).toBe(1);
    },
    scaleLivenessMs(30_000),
  );

  test('a same-named helper cannot replace the SDK Web Push binding', () => {
    const { status, output } = runProofCopy(undefined, {
      path: 'src-ui/src/hooks/web-push-browser-registration.ts',
      mutate: (source) => {
        const sdk = "from '@kontourai/station-sdk';";
        expect(source).toContain(sdk);
        return source.replace(sdk, "from './unowned-push-api';");
      },
    });
    expect(output).toContain(
      'Web Push browser registration must call fetchWebPushRegistration from @kontourai/station-sdk.',
    );
    expect(output).toContain('Repo guardrail proof failed');
    expect(status).toBe(1);
  });

  test('the Web Push registration owner refuses direct network calls', () => {
    const { status, output } = runProofCopy(undefined, {
      path: 'src-ui/src/hooks/web-push-browser-registration.ts',
      mutate: (source) =>
        `${source}\nvoid window.fetch('/api/system/push-subscribe');\n`,
    });
    expect(output).toContain(
      'Web Push browser registration must not issue raw fetch() calls.',
    );
    expect(output).toContain('Repo guardrail proof failed');
    expect(status).toBe(1);
  });

  test('a retired required source is a named finding, not an uncaught ENOENT', () => {
    const { status, output } = runProofCopy((source) =>
      source.replace(
        "readRequiredSource(\n  '../src-ui/src/views/MonitoringView.tsx',\n)",
        "readRequiredSource('../src-ui/src/components/coding-layout/CodingLayout.tsx')",
      ),
    );

    // The whole defect: this used to throw before any verdict existed.
    expect(output).not.toContain('ERR_MODULE_NOT_FOUND');
    expect(output).not.toMatch(/^\s*at .+:\d+:\d+$/m);
    expect(output).toContain(
      'Missing required guardrail source: ../src-ui/src/components/coding-layout/CodingLayout.tsx',
    );
    // ...and the run still reached the aggregate verdict rather than dying.
    expect(output).toContain('Repo guardrail proof failed');
    expect(status).toBe(1);
  });

  test('the rest of the suite is still evaluated after a missing source', () => {
    const { output } = runProofCopy((source) =>
      source.replace(
        "readRequiredSource(\n  '../src-ui/src/views/MonitoringView.tsx',\n)",
        "readRequiredSource('../src-ui/src/components/coding-layout/CodingLayout.tsx')",
      ),
    );

    // An empty source makes that guardrail's own hook assertion fail, which
    // proves evaluation continued past the missing read instead of unwinding —
    // the behaviour the ENOENT crash denied.
    expect(output).toContain(
      'MonitoringView must use the shared session diagnostics query.',
    );
  });
});

describe('proof:repo-guardrails parses required JSON without crashing', () => {
  // Found by independent review of the first fix: converting the reads to the
  // fail-closed reader is not enough when a caller immediately parses the
  // result. The reader returns '' for a missing file, and JSON.parse('')
  // throws — reintroducing the exact crash-before-verdict this proof was
  // repaired for, for that one source.
  test('a missing JSON source is a finding, not a SyntaxError', () => {
    const { status, output } = runProofCopy((source) =>
      source.replace(
        "readRequiredJson('../package.json')",
        "readRequiredJson('../package.json.retired')",
      ),
    );

    expect(output).not.toContain('SyntaxError');
    expect(output).toContain(
      'Missing required guardrail source: ../package.json.retired',
    );
    // Evaluation continued: the guardrails reading it failed on their own terms.
    expect(output).toContain('package.json is missing required script');
    expect(output).toContain('Repo guardrail proof failed');
    expect(status).toBe(1);
  });

  test('a required source that is not JSON is a named finding', () => {
    const { status, output } = runProofCopy((source) =>
      source.replace(
        "readRequiredJson('../package.json')",
        "readRequiredJson('../README.md')",
      ),
    );

    expect(output).not.toContain('SyntaxError:');
    expect(output).toContain(
      'Required guardrail source ../README.md is not valid JSON',
    );
    expect(output).toContain('Repo guardrail proof failed');
    expect(status).toBe(1);
  });
});

describe('proof:repo-guardrails baseline can only shrink', () => {
  test('the historical violation baseline is fully burned down', () => {
    const known = JSON.parse(
      readFileSync(
        join(repoRoot, 'scripts/proof-repo-guardrails-baseline.json'),
        'utf8',
      ),
    ).knownViolations as string[];

    expect(known).toEqual([]);
  });

  test('a violation outside the baseline fails the proof by name', () => {
    const { status, output } = runProofCopy((source) =>
      source.replace(
        "for (const requiredHook of ['useAuthStatusQuery', 'useRenewAuthMutation']) {",
        "for (const requiredHook of ['useAHookThatIsNotCalled']) {",
      ),
    );

    expect(output).toContain('AuthContext must use useAHookThatIsNotCalled.');
    expect(status).toBe(1);
  });

  test('a missing source can never be baselined away', () => {
    // The reader returns '' for a missing file, which makes every negative
    // `must not inline X` assertion about it vacuously true. The missing-source
    // finding is the only thing still holding those up, so baselining it would
    // absorb the absence AND silently pass all of them.
    const { status, output } = runProofCopy((source) =>
      source.replace(
        'const baselinedMissingSources = (baseline.knownViolations ?? []).filter(',
        `const baselinedMissingSources = [...(baseline.knownViolations ?? []), 'Missing required guardrail source: ../src-ui/src/components/coding-layout/CodingLayout.tsx.'].filter(`,
      ),
    );

    expect(output).toContain(
      'a missing guardrail source may never be baselined',
    );
    expect(output).toContain('do not record its absence');
    expect(status).toBe(1);
  });

  test('a baselined violation that no longer occurs fails until it is deleted', () => {
    const known = JSON.parse(
      readFileSync(
        join(repoRoot, 'scripts/proof-repo-guardrails-baseline.json'),
        'utf8',
      ),
    ).knownViolations as string[];
    expect(known).toEqual([]);

    const { status, output } = runProofCopy((source) =>
      source.replace(
        'const knownViolations = new Set(baseline.knownViolations ?? []);',
        `const knownViolations = new Set([...(baseline.knownViolations ?? []), 'a violation nothing emits']);`,
      ),
    );

    expect(output).toContain('baselined violation(s) no longer occur');
    expect(output).toContain('a violation nothing emits');
    expect(status).toBe(1);
  });
});
