import { readFileSync } from 'node:fs';
import { projectReviewLayoutHref } from '@kontourai/station-contracts/layout';
import { parseManagedPolicyDocument } from '@kontourai/station-contracts/managed-policy';
import ts from 'typescript-api';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { agentAudienceRefusal } from '../../src-server/services/agents/agent-audience.js';
import { isAutomationAction } from '../../src-server/services/automation/automation-config-validation.js';
import { renderInline } from '../build-github-pages.mjs';
import { listTrackedMarkdownFiles } from '../check-markdown-links.mjs';
import { renderLearningDocument } from '../lib/learning-markdown.mjs';

const read = (file: string) => readFileSync(file, 'utf8');

/** Read exactly one named interface, not the text up to its next neighbour. */
function interfaceFields(text: string, name: string): string[] {
  const source = ts.createSourceFile(
    'contract.ts',
    text,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const declarations = source.statements
    .filter(ts.isInterfaceDeclaration)
    .filter((declaration) => declaration.name.text === name);
  if (declarations.length !== 1)
    throw new Error(
      `Expected one ${name} interface${declarations.length === 0 ? ' (missing)' : ''}`,
    );
  return declarations[0].members.map((member) => {
    if (
      !ts.isPropertySignature(member) ||
      (!ts.isIdentifier(member.name) && !ts.isStringLiteral(member.name))
    )
      throw new Error(`Unsupported ${name} member`);
    return member.name.text;
  });
}

describe('documentation foundations', () => {
  const files = new Set(listTrackedMarkdownFiles());
  function examples(file: string): unknown[] {
    const source = read(file);
    // Only fenced blocks can carry a language. Leave nesting, info strings
    // and line numbers to the renderer, but avoid rendering fence-free pages.
    if (!source.includes('```') && !source.includes('~~~')) return [];
    const { jsonExamples } = renderLearningDocument(
      source,
      file,
      files,
      'main',
    );
    return jsonExamples.map(
      ({ text, line }: { text: string; line: number }) => {
        try {
          return JSON.parse(text);
        } catch (cause) {
          throw new Error(`${file}:${line} expected one complete JSON value`, {
            cause,
          });
        }
      },
    );
  }

  it.each(['guides', 'user', 'reference'])(
    'parses JSON examples in docs/%s',
    (area) => {
      const docs = [...files].filter((file) =>
        file.startsWith(`docs/${area}/`),
      );
      expect(docs.flatMap(examples).length).toBeGreaterThan(0);
    },
  );

  it('accepts the documented examples through the policy and audience validators', () => {
    const policies = examples('docs/guides/managed-policy.md');
    expect(policies.length).toBeGreaterThan(0);
    for (const policy of policies)
      expect(parseManagedPolicyDocument(policy)).toMatchObject({
        ok: true,
        document: policy,
      });
    const audiences = examples('docs/reference/config.md').filter(
      (value) =>
        value &&
        typeof value === 'object' &&
        'version' in value &&
        value.version === 'station.agent-audience/v1',
    );
    expect(audiences).toEqual(
      expect.arrayContaining(
        ['operator', 'project-permission', 'project-roles'].map((kind) =>
          expect.objectContaining({ kind }),
        ),
      ),
    );
    for (const audience of audiences)
      expect(
        agentAudienceRefusal({ audience, project: 'demo' }),
      ).toBeUndefined();
  });

  it('accepts the stepped automation both alone and with the documented team assignment', () => {
    const values = examples('docs/user/automations.md');
    const actions = values.filter(
      (value) => value && typeof value === 'object' && 'steps' in value,
    );
    const assignments = values.filter(
      (value) => value && typeof value === 'object' && 'team' in value,
    );
    expect(actions.length).toBeGreaterThan(0);
    expect(assignments.length).toBeGreaterThan(0);
    for (const action of actions) {
      if (!isAutomationAction(action))
        throw new Error('Invalid stepped action');
      for (const responsibility of assignments)
        expect(isAutomationAction({ ...action, responsibility })).toBe(true);
    }
  });

  it('keeps the Cedar reference and license provenance on the packaged version', () => {
    const { dependencies } = JSON.parse(read('package.json'));
    const version = dependencies['@cedar-policy/cedar-wasm'];
    expect(read('docs/reference/cedar-policy.md')).toContain(
      `\`@cedar-policy/cedar-wasm\` **${version}**`,
    );
    const provenance = read('packaging/licenses/cedar/README.md');
    expect(provenance.split('\n')[0]).toBe(`# Cedar ${version}`);
    expect(provenance).toContain(
      `https://github.com/cedar-policy/cedar/tree/v${version} `,
    );
  });

  it('identifies ACP as the Agent Client Protocol', () => {
    const title = read('docs/guides/acp.md').split('\n')[0];
    expect(title).toContain('Agent Client Protocol (ACP)');
  });

  it('preserves external Markdown targets while routing local Pages documents to HTML', () => {
    const external =
      'https://github.com/kontourai/station/blob/main/docs/guides/starter-work.md';
    const html = renderInline(
      `[Source](${external}) [Section](${external}#start-a-task) [Local](../guides/testing.md#tests)`,
    );
    expect(html).toContain(`href="${external}"`);
    expect(html).toContain(`href="${external}#start-a-task"`);
    expect(html).toContain('href="../guides/testing.html#tests"');
  });

  it('binds getting-started channel facts and review route to their current source owners', () => {
    const guide = read('docs/user/getting-started.md');
    const starterGuide = read('docs/guides/starter-work.md');
    const installer = read('install.sh');
    const { channels } = JSON.parse(read('config/channel-ports.json')) as {
      channels: Record<string, { instanceDirectory: string; uiPort: number }>;
    };
    const { stable, nightly } = channels;

    for (const fact of [
      `~/.station/installs/${stable.instanceDirectory}`,
      `~/.station/instances/${stable.instanceDirectory}`,
      `http://localhost:${stable.uiPort}`,
      'station-nightly',
      `~/.station/instances/${nightly.instanceDirectory}`,
      `http://localhost:${nightly.uiPort}`,
      'STATION_CHANNEL=nightly',
    ])
      expect(guide).toContain(fact);
    expect(guide).not.toContain('~/.local/share/station/current');
    expect(guide).not.toContain('http://localhost:3000');
    expect(installer).toContain('runtime_launcher_name=station-nightly');
    expect(installer).toContain(
      `station_home="\${STATION_HOME:-$station_root/instances/$runtime_channel}"`,
    );
    expect(guide).toContain(
      'https://github.com/kontourai/station/blob/main/docs/guides/starter-work.md',
    );
    // The guide routes to Starters, whose Review link comes from the contract.
    const reviewHref = decodeURIComponent(
      projectReviewLayoutHref('<slug>', { receipt: '...' }),
    );
    expect(starterGuide).toContain(`\`${reviewHref}\``);
  });

  it('keeps product-law authoring explanatory while linking its generated reference', () => {
    const guide = read('docs/guides/product-law-authoring.md');
    const reference = read('docs/reference/product-laws.md');
    expect(guide).toContain('../reference/product-laws.md');
    expect(guide).toContain('Affected-path disposition');
    expect(guide).toContain('PASS');
    expect(guide).toContain('FAIL');
    expect(guide).toContain('NOT_VERIFIED');
    expect(guide).not.toContain('| ID | Observable invariant |');
    expect(reference).toContain('<!-- station:product-laws:start -->');
    expect(reference).not.toContain('scripts/');
  });

  it('keeps the plugin manifest field reference complete against the contract', () => {
    const contract = read('packages/contracts/src/plugin.ts');
    const contractFields = interfaceFields(contract, 'PluginManifest');

    const guide = read('docs/guides/plugins.md');
    const fieldTable = guide.match(
      /### Field Reference([\s\S]*?)#### Reserved plugin names/,
    )?.[1];
    expect(fieldTable).toBeTruthy();
    const documentedFields = new Set(
      [...(fieldTable ?? '').matchAll(/^\| `([^`]+)` \|/gm)].map(
        (match) => match[1].split('.')[0],
      ),
    );

    expect([...documentedFields].sort()).toEqual(contractFields.sort());
  });

  it('extracts only manifest properties across nested types and intervening rejection interfaces', () => {
    expect(
      interfaceFields(
        `
      export interface PluginManifest {
        name: string;
        settings?: { nested: { value: string } };
        'entrypoint'?: string;
      }
      export interface PluginManifestRejection { code: string; reason: string; }
      export interface InstalledRejectedPlugin { name: string; status: 'rejected'; recovery: unknown; }
      export interface PluginOverrideConfig { enabled: boolean; }
    `,
        'PluginManifest',
      ),
    ).toEqual(['name', 'settings', 'entrypoint']);
  });

  it('refuses missing or merged duplicate manifest declarations instead of vacuous field parity', () => {
    expect(() =>
      interfaceFields('export interface Other {}', 'PluginManifest'),
    ).toThrow('Expected one');
    expect(() =>
      interfaceFields(
        'interface PluginManifest { name: string } interface PluginManifest { added: string }',
        'PluginManifest',
      ),
    ).toThrow('Expected one');
  });

  it('defers shared UI explorer, manifest, tokens, themes, and accessibility to Kontour UI', () => {
    for (const file of [
      'docs/guides/theming.md',
      'docs/guides/responsive-ui.md',
    ]) {
      const guide = read(file);
      expect(guide).toContain(
        'https://github.com/kontourai/ui/blob/main/docs/consumer-guide.md',
      );
      expect(guide).toContain(
        'https://github.com/kontourai/ui/blob/main/docs/explorer-manifest.json',
      );
      expect(guide).toContain('`--k-*`');
      expect(guide).toContain('accessibility');
      expect(guide).toContain('Station owns only adopter behavior');
    }
  });

  it('keeps uninstall channel-explicit, custom-root-safe, and runtime-scoped', () => {
    const guide = read('docs/user/getting-started.md');
    const cli = read('docs/reference/cli.md');
    // The documented `${STATION_ROOT:-$HOME/.station}/installs/<channel>`
    // path is the installer's one-root layout.
    const installer = read('install.sh');
    expect(installer).toContain('normalized_station_root()');
    expect(installer).toContain('station_root="$(normalized_station_root)"');
    expect(installer).toContain(
      'install_root="$' +
        '{STATION_INSTALL_ROOT:-$station_root/installs/$runtime_channel}"',
    );
    for (const source of [guide, cli]) {
      expect(source).toContain(
        `STATION_CHANNEL=stable "\${STATION_ROOT:-$HOME/.station}/installs/stable/current/install.sh" uninstall`,
      );
    }
    expect(guide).toContain(
      `STATION_CHANNEL=nightly "\${STATION_ROOT:-$HOME/.station}/installs/nightly/current/install.sh" uninstall`,
    );
    expect(cli).not.toContain('STATION_CHANNEL=preview');
    expect(cli).toContain('selected runtime instance data');
  });

  it('keeps current guidance on the shared-root versus runtime-home contract', () => {
    const currentSurfaces = [
      'docs/glossary.md',
      'docs/guides/development.md',
      'docs/guides/desktop-tray.md',
      'docs/guides/monitoring.md',
      'docs/guides/plugins.md',
      'docs/guides/knowledge.md',
      'docs/guides/web-push-notifications.md',
      'docs/reference/api.md',
      'docs/reference/cli.md',
      'docs/reference/config.md',
      'packages/cli/README.md',
      'packages/sdk/README.md',
    ].map((file) => [file, read(file)] as const);
    const forbiddenRuntimePaths = [
      '~/.station/config/app.json',
      '~/.station/monitoring',
      '~/.station/plugins',
      '~/.station/agents',
      '~/.station/integrations',
      '~/.station/plugin-grants.json',
      '~/.station/service',
      '~/.station/logs',
    ];
    for (const [file, source] of currentSurfaces) {
      for (const stale of forbiddenRuntimePaths) {
        expect(
          source,
          `${file} contains stale runtime path ${stale}`,
        ).not.toContain(stale);
      }
    }

    const development = read('docs/guides/development.md');
    expect(development).toContain('$STATION_ROOT/config/profiles.json');
    expect(development).toContain('dev/<worktree-id>/');
    expect(development).toContain(
      'shared root is not a runtime cleanup target',
    );

    const cli = read('docs/reference/cli.md');
    expect(cli).toContain('| `STATION_ROOT` | shared app data |');
    expect(cli).toContain(
      '`STATION_HOME` → `<STATION_ROOT>/instances/<channel>`',
    );
    expect(cli).toContain('<STATION_HOME>/config/app.json');
    expect(cli).toContain('it never authorizes deleting `STATION_ROOT`');

    const tray = read('docs/guides/desktop-tray.md');
    expect(tray).toContain('$STATION_ROOT/config/profiles.json');
    expect(tray).toContain('localService.baseDir');
    expect(tray).toContain('never guesses from `service/default.json`');
  });

  it('documents the published client package with registry-verified npx and a local fallback', () => {
    const packageDocument = JSON.parse(read('packages/cli/package.json')) as {
      name: string;
      private?: boolean;
      publishConfig?: { access?: string };
    };
    const packageReadme = read('packages/cli/README.md');
    expect(packageDocument.name).toBe('@kontourai/station-cli');
    // publishable, not private: the package this documents is meant to
    // reach npm. Whether it is LIVE on the registry yet is a registry-side
    // fact this static check cannot see (see the fail-closed trusted
    // publisher preflight in publish-packages.yml / nightly.yml instead) —
    // this only guards against the package regressing back to `private`
    // while the docs still claim otherwise.
    expect(packageDocument.private).not.toBe(true);
    expect(packageDocument.publishConfig?.access).toBe('public');
    expect(packageReadme).toContain('npx @kontourai/station-cli@latest');
    expect(packageReadme).toContain(
      'npm view @kontourai/station-cli version dist-tags',
    );
    expect(packageReadme).toContain(
      'Use a channel tag only after `npm view` reports it',
    );
    expect(packageReadme).not.toContain('npx @kontourai/station-cli@nightly');
    expect(packageReadme).toContain('./station <command> [args]');
    expect(packageReadme).toContain(
      "selected channel's runtime-resolver loopback origin",
    );
    expect(packageReadme).not.toContain('127.0.0.1:3141');
  });

  // The rendered help's fallback target is pinned at its owner, the CLI help
  // test ('lifecycle runtime defaults' in packages/cli cli-help.test.ts).
  it('documents the CLI target fallback as the channel runtime-resolver port', () => {
    const reference = read('docs/reference/cli.md');
    expect(reference).toContain('runtime-resolver server port');
    expect(reference).not.toContain(
      'Loopback default target | `http://127.0.0.1:$' + '{STATION_PORT:-3141}`',
    );
  });
});

describe('documentation freshness sweep contract', () => {
  it('runs on a schedule with read-only contents and issue writes on the sweep jobs alone', () => {
    const workflow = parse(
      readFileSync('.github/workflows/docs-freshness-sweep.yml', 'utf8'),
    );
    expect(Object.keys(workflow.on)).toEqual(['schedule', 'workflow_dispatch']);
    expect(workflow.permissions).toEqual({ contents: 'read' });
    expect(Object.keys(workflow.jobs)).toEqual([
      'sweep',
      'sweep-issue',
      'hygiene',
      'hygiene-issue',
    ]);
    expect(workflow.jobs.sweep.if).toBeUndefined();
    const text = JSON.stringify(workflow);
    expect(text).not.toMatch(/secrets\./);
    for (const job of Object.values(workflow.jobs) as {
      steps: { with?: Record<string, unknown> }[];
    }[])
      expect(job.steps[0].with?.['persist-credentials']).toBe(false);
  });

  // The hygiene job runs third-party install code; it must never hold a
  // token that can write. The issue job writes but installs nothing.
  it('keeps the dependency-installing hygiene job read-only', () => {
    const workflow = parse(
      readFileSync('.github/workflows/docs-freshness-sweep.yml', 'utf8'),
    );
    const { hygiene, 'hygiene-issue': issue } = workflow.jobs;
    expect(hygiene.permissions).toEqual({
      contents: 'read',
      issues: 'read',
      'pull-requests': 'read',
    });
    expect(issue.permissions).toEqual({ contents: 'read', issues: 'write' });
    expect(issue.needs).toBe('hygiene');
    const runs = (job: { steps: { run?: string }[] }) =>
      job.steps.map((step) => step.run ?? '').join('\n');
    expect(runs(hygiene)).toContain('npm run dependencies:ci');
    expect(runs(hygiene)).toContain('npm run hygiene:report');
    expect(runs(issue)).not.toMatch(/dependencies:ci|npm (ci|install)|pnpm/);
    expect(runs(issue)).toContain('scripts/hygiene-report.mjs --upsert');
  });

  // #4270: the freshness report needs installed packages, so it follows the
  // same split. The issue job runs only after a successful report, so a
  // failed sweep cannot close the issue on a missing report.
  it('reports freshness from a read-only installing job and writes the issue from a dependency-free one', () => {
    const workflow = parse(
      readFileSync('.github/workflows/docs-freshness-sweep.yml', 'utf8'),
    );
    const { sweep, 'sweep-issue': issue } = workflow.jobs;
    type Step = { run?: string; uses?: string; with?: Record<string, string> };
    const runs = (job: { steps: Step[] }) =>
      job.steps.map((step) => step.run ?? '').join('\n');
    expect(sweep.permissions).toEqual({ contents: 'read' });
    expect(sweep.steps[0].with?.['fetch-depth']).toBe(0);
    const install = sweep.steps.findIndex(
      (step: Step) => step.run === 'npm run dependencies:ci',
    );
    const reportStep = sweep.steps.findIndex((step: Step) =>
      step.run?.startsWith('node scripts/docs-freshness-sweep.mjs --report'),
    );
    expect(install).toBeGreaterThan(0);
    expect(reportStep).toBeGreaterThan(install);
    const upload = sweep.steps.find((step: Step) =>
      step.uses?.startsWith('actions/upload-artifact@'),
    );
    expect(upload?.with).toMatchObject({
      name: 'docs-freshness-report',
      path: '.artifacts/docs-freshness-report.md',
    });
    expect(issue.needs).toBe('sweep');
    expect(issue.if).not.toMatch(/always\(\)|!cancelled\(\)|failure\(\)/);
    expect(issue.permissions).toEqual({ contents: 'read', issues: 'write' });
    const download = issue.steps.find((step: Step) =>
      step.uses?.startsWith('actions/download-artifact@'),
    );
    expect(download?.with).toMatchObject({
      name: 'docs-freshness-report',
      path: '.artifacts',
    });
    expect(runs(issue)).not.toMatch(/dependencies:ci|npm (ci|install)|pnpm/);
    expect(runs(issue)).toContain(
      'scripts/docs-freshness-sweep.mjs --upsert --report .artifacts/docs-freshness-report.md',
    );
  });

  // An install-time script must not be able to save a package-manager cache
  // that other workflows on main restore.
  it('keeps every job in the sweep workflow off the package-manager cache', () => {
    const workflow = parse(
      readFileSync('.github/workflows/docs-freshness-sweep.yml', 'utf8'),
    );
    const setups = Object.values(
      workflow.jobs as Record<
        string,
        { steps: { uses?: string; with?: Record<string, unknown> }[] }
      >,
    ).flatMap((job) =>
      job.steps.filter((step) => step.uses?.startsWith('actions/setup-node@')),
    );
    expect(setups).toHaveLength(4);
    for (const step of setups)
      expect(step.with?.['package-manager-cache']).toBe(false);
  });
});
