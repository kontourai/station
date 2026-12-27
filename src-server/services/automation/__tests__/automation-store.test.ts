import { chmodSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import {
  AUTOMATION_EXECUTION_LIMITS,
  type AutomationAction,
  type AutomationGrant,
} from '@kontourai/station-contracts/automation';
import { beforeEach, describe, expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { automationConfigurationFingerprint } from '../automation-intent.js';
import {
  AutomationPolicyUnavailableError,
  AutomationStore,
  AutomationValidationError,
  type CreateAutomationRuleInput,
} from '../automation-store.js';

const makeTempDir = trackTempDirs();

const GRANT: AutomationGrant = {
  projectId: 'station',
  agentId: 'repairer',
  actions: ['dispatch-task'],
};

const DISPATCH: AutomationAction = {
  kind: 'dispatch-task',
  projectId: 'station',
  agentId: 'repairer',
  instructions: 'Diagnose the failing qualification run.',
  budget: { maxTurns: 4, maxTokens: 200_000, maxWallRuntimeMs: 1_800_000 },
};

function ruleInput(
  sourceId: string,
  overrides: Partial<CreateAutomationRuleInput> = {},
): CreateAutomationRuleInput {
  return {
    name: 'Repair main qualification',
    sourceId,
    match: {
      type: 'github.workflow_run.completed',
      where: {
        'workflow.path': '.github/workflows/main-qualification.yml',
        'run.head_branch': 'main',
        'run.conclusion': ['failure', 'timed_out'],
      },
    },
    episode: {
      keyFields: ['repository', 'workflow.path', 'run.head_branch'],
      closeOn: {
        type: 'github.workflow_run.completed',
        where: { 'run.conclusion': 'success' },
      },
      maxAttempts: 1,
    },
    action: DISPATCH,
    rateLimit: { maxStartsPerHour: 2 },
    ...overrides,
  };
}

describe('AutomationStore', () => {
  let home: string;
  let store: AutomationStore;

  beforeEach(() => {
    home = makeTempDir('automation-store-');
    store = new AutomationStore(home);
  });

  async function grantedSource() {
    return store.createSource({
      kind: 'github-poll',
      name: 'station',
      repository: 'kontourai/station',
      grants: [GRANT],
    });
  }

  test('a missing file reads as an empty configuration', () => {
    expect(store.read()).toEqual({ schemaVersion: 1, sources: [], rules: [] });
  });

  test('round-trips sources and rules through a fresh store on the same home', async () => {
    const { source } = await grantedSource();
    const rule = await store.createRule(ruleInput(source.id));

    const reread = new AutomationStore(home).read();
    expect(reread.sources).toEqual([
      {
        id: source.id,
        kind: 'github-poll',
        name: 'station',
        repository: 'kontourai/station',
        enabled: false,
        grants: [GRANT],
      },
    ]);
    expect(reread.rules).toEqual([rule]);
  });

  test('new item rules round-trip alongside the existing workflow-run rule', async () => {
    const { source } = await grantedSource();
    const legacy = await store.createRule(ruleInput(source.id));
    expect(new AutomationStore(home).read().rules).toEqual([legacy]);
    const issue = await store.createRule(
      ruleInput(source.id, {
        name: 'Triage outside issues',
        match: {
          type: 'github.issue.opened',
          where: { 'issue.author_association': ['MEMBER', 'CONTRIBUTOR'] },
        },
        episode: undefined,
      }),
    );
    const pull = await store.createRule(
      ruleInput(source.id, {
        name: 'Triage pull requests',
        match: {
          type: 'github.pull_request.opened',
          where: {
            'pull_request.author_association': 'COLLABORATOR',
            'pull_request.draft': 'false',
          },
        },
        episode: undefined,
        action: { ...DISPATCH, approvalMode: 'auto' },
      }),
    );
    expect(new AutomationStore(home).read().rules).toEqual([
      legacy,
      issue,
      pull,
    ]);
  });

  test.each(['issue.title', 'issue.labels', 'issue.author.login'])(
    'new issue rule refuses matching on %s',
    async (field) => {
      const { source } = await grantedSource();
      await expect(
        store.createRule(
          ruleInput(source.id, {
            match: {
              type: 'github.issue.opened',
              where: {
                'issue.author_association': 'MEMBER',
                [field]: 'example',
              },
            },
            episode: undefined,
          }),
        ),
      ).rejects.toMatchObject({
        problems: [expect.stringContaining(`unknown field ${field}`)],
      });
    },
  );

  test.each(['github.issue.opened', 'github.pull_request.opened'] as const)(
    '%s requires the author association even when a repository is specified',
    async (type) => {
      const { source } = await grantedSource();
      await expect(
        store.createRule(
          ruleInput(source.id, {
            match: { type, where: { repository: 'kontourai/station' } },
            episode: undefined,
          }),
        ),
      ).rejects.toMatchObject({
        problems: [expect.stringContaining('author_association is required')],
      });
    },
  );

  test.each(['auto', 'connection-default'] as const)(
    'outside authors are refused under %s approval',
    async (approvalMode) => {
      const { source } = await grantedSource();
      await expect(
        store.createRule(
          ruleInput(source.id, {
            match: {
              type: 'github.issue.opened',
              where: { 'issue.author_association': ['MEMBER', 'NONE'] },
            },
            episode: undefined,
            action: { ...DISPATCH, approvalMode },
          }),
        ),
      ).rejects.toMatchObject({
        problems: [
          expect.stringContaining(
            'outside GitHub authors require approvalMode ask',
          ),
        ],
      });
    },
  );

  test('a new issue rule refuses an episode policy', async () => {
    const { source } = await grantedSource();
    await expect(
      store.createRule(
        ruleInput(source.id, {
          match: {
            type: 'github.issue.opened',
            where: { 'issue.author_association': 'OWNER' },
          },
          episode: { keyFields: ['repository'], maxAttempts: 1 },
        }),
      ),
    ).rejects.toMatchObject({
      problems: [expect.stringContaining('cannot have an episode policy')],
    });
  });

  test('webhook-only events refuse a github-poll source while new issue rules accept a github-webhook source', async () => {
    const { source: pollSource } = await grantedSource();
    await expect(
      store.createRule(
        ruleInput(pollSource.id, {
          match: {
            type: 'github.check_suite.completed',
            where: { 'check_suite.conclusion': 'failure' },
          },
          episode: undefined,
        }),
      ),
    ).rejects.toMatchObject({
      problems: [expect.stringContaining('require a github-webhook source')],
    });
    const { source: webhookSource } = await store.createSource({
      kind: 'github-webhook',
      name: 'webhook',
      repository: 'kontourai/station',
      grants: [GRANT],
    });
    const rule = await store.createRule(
      ruleInput(webhookSource.id, {
        match: {
          type: 'github.issue.opened',
          where: { 'issue.author_association': 'OWNER' },
        },
        episode: undefined,
      }),
    );
    expect(rule.match.type).toBe('github.issue.opened');
  });

  test('writes the file 0600 inside a 0700 security directory', async () => {
    await grantedSource();
    expect(statSync(store.path).mode & 0o777).toBe(0o600);
    expect(statSync(`${home}/security`).mode & 0o777).toBe(0o700);
  });

  test('creates sources disabled and rules in observe mode with server-issued ids', async () => {
    const { source } = await grantedSource();
    const rule = await store.createRule(ruleInput(source.id));
    expect(source.enabled).toBe(false);
    expect(rule.mode).toBe('observe');
    expect(JSON.parse(readFileSync(store.path, 'utf8')).rules[0]).toEqual(
      expect.objectContaining({ mode: 'observe' }),
    );
    expect(
      JSON.parse(readFileSync(store.path, 'utf8')).rules[0],
    ).not.toHaveProperty('enabled');
    expect(source.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(rule.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(rule.id).not.toBe(source.id);
  });

  test('a webhook secret is returned once and never projected', async () => {
    const created = await store.createSource({
      kind: 'github-webhook',
      name: 'station push',
      repository: 'kontourai/station',
    });
    expect(created.secret).toMatch(/^[0-9a-f]{64}$/);
    expect(created.source).toMatchObject({ hasSecret: true });
    expect(created.source).not.toHaveProperty('secret');
    expect(JSON.stringify(store.listSources())).not.toContain(created.secret);
    // The secret is persisted locally for signature verification.
    expect(readFileSync(store.path, 'utf8')).toContain(created.secret);
  });

  describe('fails closed', () => {
    test('corrupt JSON throws policy_unavailable, never an empty config', async () => {
      await grantedSource();
      writeFileSync(store.path, '{"schemaVersion":1,"sources":[', 'utf8');
      expect(() => store.read()).toThrow(AutomationPolicyUnavailableError);
      expect(() => store.read()).toThrow(
        expect.objectContaining({ code: 'policy_unavailable' }),
      );
      expect(() => store.listSources()).toThrow(
        AutomationPolicyUnavailableError,
      );
    });

    test('a mutation never overwrites a corrupt file', async () => {
      await grantedSource();
      writeFileSync(store.path, 'not json', 'utf8');
      await expect(grantedSource()).rejects.toBeInstanceOf(
        AutomationPolicyUnavailableError,
      );
      expect(readFileSync(store.path, 'utf8')).toBe('not json');
    });

    const MAX_ID = 'i'.repeat(128);
    const withRule = (c: any, change: (rule: any) => any) => ({
      ...c,
      rules: [change(c.rules[0])],
    });
    const withSource = (c: any, change: (source: any) => any) => ({
      ...c,
      sources: [change(c.sources[0]), ...c.sources.slice(1)],
    });
    const withWhere = (c: any, where: unknown) =>
      withRule(c, (rule) => ({ ...rule, match: { ...rule.match, where } }));
    test.each([
      [
        'an unknown top-level field',
        (c: any) => ({ ...c, extra: true }),
        /configuration: unknown field extra/,
      ],
      [
        'an unknown source field',
        (c: any) => withSource(c, (s) => ({ ...s, allowFork: true })),
        /sources\[0\]: unknown field allowFork/,
      ],
      [
        'an unknown source kind',
        (c: any) => withSource(c, (s) => ({ ...s, kind: 'gitlab-poll' })),
        /sources\[0\]: unknown source kind/,
      ],
      [
        'a regex-shaped matcher value',
        (c: any) => withWhere(c, { 'run.head_branch': { regex: '^main$' } }),
        /where\.run\.head_branch: must be an exact string or list/,
      ],
      [
        'a numeric matcher value',
        (c: any) => withWhere(c, { 'run.id': 1 }),
        /where\.run\.id: must be an exact string or list/,
      ],
      [
        'an empty where',
        (c: any) => withWhere(c, {}),
        /where: must name at least one field/,
      ],
      [
        'a matcher on a field the event never carries',
        (c: any) => withWhere(c, { 'head_commit.message': 'fix' }),
        /where: unknown field head_commit\.message/,
      ],
      [
        'a matcher value one past the length bound',
        (c: any) => withWhere(c, { 'run.head_branch': 'b'.repeat(257) }),
        /where\.run\.head_branch: must be an exact string or list/,
      ],
      [
        'a source without the rule grant',
        (c: any) => withSource(c, (s) => ({ ...s, grants: undefined })),
        /rules\[0\]: action is not granted by source/,
      ],
      [
        'a source id one past the length bound',
        (c: any) => withSource(c, (s) => ({ ...s, id: `${MAX_ID}x` })),
        /sources\[0\]: id invalid/,
      ],
      [
        'a grant agent id one past the length bound',
        (c: any) =>
          withSource(c, (s) => ({
            ...s,
            grants: [{ ...s.grants[0], agentId: `${MAX_ID}x` }],
          })),
        /grants\[0\]: agentId invalid/,
      ],
      [
        'a credential binding one past the length bound',
        (c: any) =>
          withSource(c, (s) => ({
            ...s,
            credentialSecretBinding: `${MAX_ID}x`,
          })),
        /credentialSecretBinding invalid/,
      ],
      [
        'a webhook secret under the floor',
        (c: any) => ({
          ...c,
          sources: [c.sources[0], { ...c.sources[1], secret: 'short' }],
        }),
        /sources\[1\]: secret must be 32 to 256 characters/,
      ],
      [
        'a webhook secret one past the ceiling',
        (c: any) => ({
          ...c,
          sources: [c.sources[0], { ...c.sources[1], secret: 's'.repeat(257) }],
        }),
        /sources\[1\]: secret must be 32 to 256 characters/,
      ],
    ])(
      'an invalid file with %s is refused on read',
      async (_name, edit, problem) => {
        const { source } = await grantedSource();
        await store.createRule(ruleInput(source.id));
        await store.createSource({
          kind: 'github-webhook',
          name: 'push',
          repository: 'kontourai/station',
        });
        const valid = JSON.parse(readFileSync(store.path, 'utf8'));
        writeFileSync(store.path, JSON.stringify(edit(valid)), 'utf8');
        expect(() => store.read()).toThrow(
          expect.objectContaining({
            code: 'policy_unavailable',
            detail: expect.stringMatching(problem),
          }),
        );
      },
    );

    test('values at their bounds are accepted', async () => {
      const { source } = await grantedSource();
      await store.createRule(ruleInput(source.id));
      const valid = JSON.parse(readFileSync(store.path, 'utf8'));
      const atBounds = withWhere(
        withSource(valid, (s) => ({
          ...s,
          credentialSecretBinding: MAX_ID,
          grants: [{ ...s.grants[0], agentId: MAX_ID }],
        })),
        { 'run.head_branch': 'b'.repeat(256) },
      );
      atBounds.rules[0].action.agentId = MAX_ID;
      writeFileSync(store.path, JSON.stringify(atBounds), 'utf8');
      expect(store.read().rules).toHaveLength(1);
    });

    test.skipIf(process.platform === 'win32')(
      'a file readable by group or others is refused as insecure',
      async () => {
        await grantedSource();
        chmodSync(store.path, 0o644);
        expect(() => store.read()).toThrow(
          expect.objectContaining({ detail: 'insecure permissions' }),
        );
        chmodSync(store.path, 0o600);
        expect(store.read().sources).toHaveLength(1);
      },
    );

    test('a file one byte past the size ceiling is refused, never truncated', async () => {
      await grantedSource();
      const valid = readFileSync(store.path, 'utf8');
      const ceiling = AUTOMATION_EXECUTION_LIMITS.maxConfigurationBytes;
      // JSON whitespace keeps the content valid at exactly the ceiling.
      writeFileSync(store.path, valid.padEnd(ceiling, ' '), 'utf8');
      expect(store.read().sources).toHaveLength(1);
      writeFileSync(store.path, valid.padEnd(ceiling + 1, ' '), 'utf8');
      expect(() => store.read()).toThrow(
        expect.objectContaining({ detail: 'file too large' }),
      );
    });
  });

  describe('two keys', () => {
    test('a rule whose source grants nothing is refused and not written', async () => {
      const { source } = await store.createSource({
        kind: 'github-poll',
        name: 'no grants',
        repository: 'kontourai/station',
      });
      await expect(store.createRule(ruleInput(source.id))).rejects.toThrow(
        AutomationValidationError,
      );
      expect(store.read().rules).toEqual([]);
    });

    test.each([
      ['another Project', { projectId: 'other' }],
      ['another Agent', { agentId: 'other' }],
    ])(
      'a dispatch through %s than the grant names is refused',
      async (_name, change) => {
        const { source } = await grantedSource();
        await expect(
          store.createRule(
            ruleInput(source.id, { action: { ...DISPATCH, ...change } }),
          ),
        ).rejects.toThrow(/not granted by source/);
        expect(store.read().rules).toEqual([]);
      },
    );

    test('notify is not an action (#4513): a stored notify grant is dropped on read, a notify rule fails closed', async () => {
      const { source } = await grantedSource();
      const rule = await store.createRule(ruleInput(source.id));
      const config = JSON.parse(readFileSync(store.path, 'utf8'));
      // A source written before #4513 may list `notify` beside a real grant.
      writeFileSync(
        store.path,
        JSON.stringify({
          ...config,
          sources: [
            {
              ...config.sources[0],
              grants: [
                { ...GRANT, actions: ['dispatch-task', 'notify'] },
                { ...GRANT, agentId: 'other', actions: ['notify'] },
              ],
            },
          ],
        }),
        { mode: 0o600 },
      );
      expect(store.read().sources[0].grants).toEqual([
        { ...GRANT, actions: ['dispatch-task'] },
        { ...GRANT, agentId: 'other', actions: [] },
      ]);
      expect(store.read().rules.map(({ id }) => id)).toEqual([rule.id]);

      // A stored notify rule named work Station never did: the whole
      // configuration is refused rather than silently dropping the rule.
      writeFileSync(
        store.path,
        JSON.stringify({
          ...config,
          rules: [
            ...config.rules,
            {
              ...config.rules[0],
              id: 'notify-rule',
              action: { kind: 'notify', priority: 'high' },
            },
          ],
        }),
        { mode: 0o600 },
      );
      expect(() => store.read()).toThrow(AutomationPolicyUnavailableError);
      await expect(
        store.createRule(
          ruleInput(source.id, {
            action: { kind: 'notify', priority: 'high' } as never,
          }),
        ),
      ).rejects.toThrow();
    });

    test('a revoked or disabled source grants nothing at run time', async () => {
      const { source } = await grantedSource();
      const rule = await store.createRule(ruleInput(source.id));
      const config = JSON.parse(readFileSync(store.path, 'utf8'));
      const write = (sourceChange: object) =>
        writeFileSync(
          store.path,
          JSON.stringify({
            ...config,
            sources: [{ ...config.sources[0], ...sourceChange }],
            rules: [{ ...config.rules[0], mode: 'live' }],
          }),
          'utf8',
        );
      write({ enabled: true });
      expect(store.actionableRules(source.id).map(({ id }) => id)).toEqual([
        rule.id,
      ]);
      write({ enabled: false });
      expect(store.actionableRules(source.id)).toEqual([]);
      write({ enabled: true, revokedAt: '2026-10-05T00:00:00.000Z' });
      // Revocation keeps the file valid but stops the rule acting.
      expect(store.read().rules).toHaveLength(1);
      expect(store.actionableRules(source.id)).toEqual([]);
      await expect(store.createRule(ruleInput(source.id))).rejects.toThrow(
        /is revoked/,
      );
    });

    test('observe and live rules are evaluated by intake; an off rule is not', async () => {
      const { source } = await grantedSource();
      const rule = await store.createRule(ruleInput(source.id));
      const config = JSON.parse(readFileSync(store.path, 'utf8'));
      const write = (mode: string) =>
        writeFileSync(
          store.path,
          JSON.stringify({
            ...config,
            sources: [{ ...config.sources[0], enabled: true }],
            rules: [{ ...config.rules[0], mode }],
          }),
          { mode: 0o600 },
        );
      for (const mode of ['observe', 'live'] as const) {
        write(mode);
        expect(store.actionableRules(source.id)).toEqual([
          expect.objectContaining({ id: rule.id, mode }),
        ]);
      }
      write('off');
      expect(store.actionableRules(source.id)).toEqual([]);
    });

    test('a rule naming an unknown source is refused', async () => {
      await expect(store.createRule(ruleInput('missing'))).rejects.toThrow(
        /does not name a source/,
      );
    });
  });

  test('an episode key field outside the event allow-list is refused', async () => {
    const { source } = await grantedSource();
    await expect(
      store.createRule(
        ruleInput(source.id, {
          episode: { keyFields: ['run.display_title'], maxAttempts: 1 },
        }),
      ),
    ).rejects.toThrow(/unknown key field/);
  });

  describe('pre-#4509 rule files', () => {
    async function writeLegacy(ruleFields: Record<string, unknown>) {
      const { source } = await grantedSource();
      const rule = await store.createRule(ruleInput(source.id));
      const config = JSON.parse(readFileSync(store.path, 'utf8'));
      const { mode: _mode, ...legacyRule } = config.rules[0];
      writeFileSync(
        store.path,
        JSON.stringify({
          ...config,
          sources: [{ ...config.sources[0], enabled: true }],
          rules: [{ ...legacyRule, ...ruleFields }],
        }),
        { mode: 0o600 },
      );
      return { source, rule };
    }

    test('enabled: true reads as live and enabled: false as off', async () => {
      const { source, rule } = await writeLegacy({ enabled: true });
      expect(store.read().rules[0]).toEqual({ ...rule, mode: 'live' });
      expect(store.read().rules[0]).not.toHaveProperty('enabled');
      expect(store.actionableRules(source.id)).toEqual([
        expect.objectContaining({ id: rule.id, mode: 'live' }),
      ]);
      const config = JSON.parse(readFileSync(store.path, 'utf8'));
      writeFileSync(
        store.path,
        JSON.stringify({
          ...config,
          rules: [{ ...config.rules[0], enabled: false }],
        }),
        { mode: 0o600 },
      );
      expect(store.read().rules[0]?.mode).toBe('off');
      expect(store.actionableRules(source.id)).toEqual([]);
    });

    test('the next write stores mode and drops the legacy flag', async () => {
      const { rule } = await writeLegacy({ enabled: true });
      await store.createRule(ruleInput(store.read().sources[0]!.id));
      const written = JSON.parse(readFileSync(store.path, 'utf8')).rules;
      expect(written[0]).toEqual(
        expect.objectContaining({ id: rule.id, mode: 'live' }),
      );
      expect(written[0]).not.toHaveProperty('enabled');
      expect(written[1]).toEqual(expect.objectContaining({ mode: 'observe' }));
    });

    test('a rule carrying both enabled and mode fails closed', async () => {
      await writeLegacy({ enabled: false, mode: 'live' });
      expect(() => store.read()).toThrow(AutomationPolicyUnavailableError);
    });

    test('a non-boolean enabled without mode fails closed', async () => {
      await writeLegacy({ enabled: 'true' });
      expect(() => store.read()).toThrow(AutomationPolicyUnavailableError);
    });
  });

  test('setEnabled sets a rule mode at the expected fingerprint; enabled keeps its earlier meaning', async () => {
    const { source } = await grantedSource();
    const rule = await store.createRule(ruleInput(source.id));
    const set = (
      change: { mode: 'off' | 'observe' | 'live' } | { enabled: boolean },
    ) =>
      store.setEnabled({
        kind: 'rule',
        id: rule.id,
        expectedFingerprint: automationConfigurationFingerprint(store.read()),
        ...change,
      } as Parameters<AutomationStore['setEnabled']>[0]);
    await set({ mode: 'live' });
    expect(store.read().rules[0]?.mode).toBe('live');
    await set({ mode: 'observe' });
    expect(store.read().rules[0]?.mode).toBe('observe');
    await set({ enabled: false });
    expect(store.read().rules[0]?.mode).toBe('off');
    await set({ enabled: true });
    expect(store.read().rules[0]?.mode).toBe('live');
    await expect(
      store.setEnabled({
        kind: 'rule',
        id: rule.id,
        expectedFingerprint: 'stale',
        mode: 'observe',
      }),
    ).rejects.toThrow(AutomationValidationError);
    expect(store.read().rules[0]?.mode).toBe('live');
  });
});

describe('a rule or grant names its Project by id or slug', () => {
  const STATION = {
    id: '5b0d3c1e-8f6a-4c2b-9d7e-1a2b3c4d5e6f',
    slug: 'station',
  };
  const raw = (store: AutomationStore) =>
    JSON.parse(readFileSync(store.path, 'utf8'));
  function storeWith(projects: { id: string; slug: string }[] | (() => never)) {
    return new AutomationStore(makeTempDir('automation-projects-'), undefined, {
      listProjects: () =>
        typeof projects === 'function' ? projects() : projects,
    });
  }

  test('creating a source and a rule with a slug writes and returns the id', async () => {
    const store = storeWith([STATION]);
    const { source } = await store.createSource({
      kind: 'github-poll',
      name: 'Main',
      repository: 'kontourai/station',
      grants: [GRANT],
    });
    expect(source.grants?.[0]?.projectId).toBe(STATION.id);
    expect(raw(store).sources[0].grants[0].projectId).toBe(STATION.id);
    const rule = await store.createRule(ruleInput(source.id));
    expect(rule.action.projectId).toBe(STATION.id);
    expect(raw(store).rules[0].action.projectId).toBe(STATION.id);
  });

  test('an edit naming no Project is refused, quoting it, and the rule is left as it was', async () => {
    const store = storeWith([STATION]);
    const { source } = await store.createSource({
      kind: 'github-poll',
      name: 'Main',
      repository: 'kontourai/station',
      grants: [GRANT],
    });
    const rule = await store.createRule(ruleInput(source.id));
    const before = readFileSync(store.path, 'utf8');
    await expect(
      store.updateRule({
        id: rule.id,
        expectedFingerprint: automationConfigurationFingerprint(store.read()),
        kinds: ['dispatch-task'],
        rule: {
          ...ruleInput(source.id),
          action: { ...DISPATCH, projectId: 'nope' },
        },
      }),
    ).rejects.toMatchObject({
      problems: ['action.projectId: no Project has the id or slug "nope"'],
    });
    expect(readFileSync(store.path, 'utf8')).toBe(before);
  });

  test('an unreadable Project list refuses a write as unavailable, not as a missing Project', async () => {
    const store = storeWith(() => {
      throw new Error('project record unreadable');
    });
    const refused = store.createSource({
      kind: 'github-poll',
      name: 'Main',
      repository: 'kontourai/station',
      grants: [GRANT],
    });
    await expect(refused).rejects.toBeInstanceOf(
      AutomationPolicyUnavailableError,
    );
    await expect(refused).rejects.toMatchObject({
      detail: 'project list unavailable',
    });
  });

  test('a read with an unreadable Project list resolves nothing and writes nothing', async () => {
    let fail = false;
    const store = new AutomationStore(
      makeTempDir('automation-projects-'),
      undefined,
      {
        listProjects: () => {
          if (fail) throw new Error('project record unreadable');
          return [STATION];
        },
      },
    );
    const { source } = await store.createSource({
      kind: 'github-poll',
      name: 'Main',
      repository: 'kontourai/station',
      grants: [GRANT],
    });
    const draft = raw(store);
    draft.sources[0].grants[0].projectId = 'station';
    writeFileSync(store.path, JSON.stringify(draft), { mode: 0o600 });
    fail = true;
    expect(store.read().sources[0]?.grants?.[0]?.projectId).toBe('station');
    await store.projectReferencesPinned();
    expect(raw(store).sources[0].grants[0].projectId).toBe('station');
    expect(source.id).toBeTruthy();
  });

  test('a stored slug is pinned to its Project on first read, so a same-slug replacement never inherits it', async () => {
    let projects = [STATION];
    const store = new AutomationStore(
      makeTempDir('automation-projects-'),
      undefined,
      {
        listProjects: () => projects,
      },
    );
    const { source } = await store.createSource({
      kind: 'github-poll',
      name: 'Main',
      repository: 'kontourai/station',
      grants: [GRANT],
    });
    await store.createRule(ruleInput(source.id));
    const draft = raw(store);
    draft.sources[0].grants[0].projectId = 'station';
    draft.rules[0].action.projectId = 'station';
    writeFileSync(store.path, JSON.stringify(draft), { mode: 0o600 });
    expect(store.read().rules[0]?.action.projectId).toBe(STATION.id);
    await store.projectReferencesPinned();
    expect(raw(store).rules[0].action.projectId).toBe(STATION.id);
    expect(raw(store).sources[0].grants[0].projectId).toBe(STATION.id);
    projects = [{ id: 'a-replacement-project', slug: 'station' }];
    expect(store.read().rules[0]?.action.projectId).toBe(STATION.id);
    expect(store.read().sources[0]?.grants?.[0]?.projectId).toBe(STATION.id);
  });
});
