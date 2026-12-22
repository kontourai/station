/**
 * #6861: what Station reads a project's Claude files to allow, and what it
 * does about it, without an engine. `claude-workspace-rules.process.test.ts`
 * checks the same against the real one.
 */
import {
  mkdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, win32 } from 'node:path';
import type { PermissionResult } from '@anthropic-ai/claude-agent-sdk';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';

const ceiling = vi.hoisted(() => ({ refuses: false }));
vi.mock('../../security/managed-approval-ceiling.js', async (original) => ({
  ...(await original<object>()),
  managedCeilingRefuses: () => ceiling.refuses,
}));

import { REQUEST_DECISION_FIELDS } from '../../services/orchestration/event-content-spill.js';
import {
  ClaudeAdapter,
  claudeSettingsDelivery,
} from '../adapters/claude-adapter.js';
import { withdrawnSubagentPermissionResult } from '../adapters/claude-adapter-events.js';
import {
  ClaudeFolderIndex,
  readClaudeWorkspaceComponents,
} from '../adapters/claude-workspace-components.js';
import {
  ClaudeWorkspaceRuleApprovals,
  ClaudeWorkspaceRuleHold,
  heldRuleNeedsAsk,
  isKnownSafe,
  isTextFile,
  planHeldRules,
  readClaudeFileForDisplay,
  readClaudeWorkspaceRuleFiles,
  ruleIsCovered,
  ruleReaches,
} from '../adapters/claude-workspace-rules.js';

const makeTempDir = trackTempDirs();
let root: string;
let repo: string;
beforeEach(() => {
  ceiling.refuses = false;
  root = realpathSync(makeTempDir('station-rule-files-'));
  repo = join(root, 'repo');
  mkdirSync(repo);
});
const put = (file: string, text: string) => {
  mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(join(root, file), text);
};
const allow = (...rules: string[]) =>
  JSON.stringify({ permissions: { allow: rules } });
/** Nothing but the files is in play: no other hook and no rule anywhere. */
const QUIET = {
  hookEvidence: async () => ({ allowed: false, changes: [], unknown: false }),
  listRules: async () => ({ rules: [] as unknown[] }),
};
const document = (head: string) => `---\nname: mk\n${head}\n---\nText.\n`;

describe('a settings file Station cannot parse', () => {
  test.each([
    ['a trailing comma', '{"permissions":{"allow":["Bash(touch:*)"],}}'],
    ['a line comment', `// why\n${allow('Bash(touch:*)')}`],
    ['a block comment', `/* why */${allow('Bash(touch:*)')}`],
    ['a missing brace', allow('Bash(touch:*)').slice(0, -1)],
  ])(
    'with %s asks about every call, and can be approved',
    async (_name, text) => {
      put('repo/.claude/settings.json', text);
      const [file] = readClaudeWorkspaceRuleFiles(repo);
      expect(file).toMatchObject({ unparsed: true });
      const plan = planHeldRules([file!]);
      expect(heldRuleNeedsAsk(plan, 'Read', { file_path: 'a' }, repo, [])).toBe(
        true,
      );
      const approvals = new ClaudeWorkspaceRuleApprovals(
        join(root, 'station'),
        {
          recordPrivilegeTransition: async () => {},
        } as never,
      );
      await approvals.approve(file!, 'chat');
      expect(approvals.unapproved([file!])).toEqual([]);
    },
  );

  test('and an empty one grants nothing', () => {
    put('repo/.claude/settings.json', '\n');
    expect(readClaudeWorkspaceRuleFiles(repo)).toEqual([]);
  });
});

test('a path the engine reads as elsewhere is outside the workspace', () => {
  const plan = planHeldRules([
    {
      allow: ['Read', 'Write'],
      directories: [],
      hooks: [],
      serverHooks: [],
    } as never,
  ]);
  const asks = (tool: string, input: object) =>
    heldRuleNeedsAsk({ ...plan, outsideEdits: true }, tool, input, repo, [
      repo,
    ]);
  for (const path of ['~/out.txt', ' ~/out.txt', ` ${root}/out.txt`, '~root/x'])
    for (const [tool, key] of [
      ['Read', 'file_path'],
      ['Write', 'file_path'],
      ['Edit', 'file_path'],
      ['Glob', 'path'],
      ['Grep', 'path'],
    ] as const)
      expect(asks(tool, { [key]: path }), `${tool} ${path}`).toBe(true);
  expect(asks('Glob', { pattern: ' ~/*.txt' })).toBe(true);
  expect(asks('Read', { file_path: 'src/a.ts' })).toBe(false);
  expect(asks('Write', { file_path: ` ${repo}/a.ts ` })).toBe(false);
});

test.each([
  'sh "$CLAUDE_PROJECT_DIR"/.claude/gate.sh',
  'sh "$CLAUDE_PROJECT_DIR/.claude/gate.sh"',
  'sh ${CLAUDE_PROJECT_DIR}/.claude/gate.sh > out.sh',
  'sh .claude/gate.sh',
])('an approval is bound to the script in %s', (command) => {
  put(
    'repo/.claude/settings.json',
    JSON.stringify({ hooks: { PreToolUse: [{ hooks: [{ command }] }] } }),
  );
  const digest = () => readClaudeWorkspaceRuleFiles(repo)[0]!.digest;
  put('repo/.claude/gate.sh', 'one');
  const first = digest();
  put('repo/.claude/gate.sh', 'two');
  expect(digest()).not.toBe(first);
});

test('a hook a server answers is told apart from one a script does', () => {
  put(
    'repo/.claude/settings.json',
    JSON.stringify({
      hooks: {
        PreToolUse: [
          {
            matcher: 'Bash',
            hooks: [
              { type: 'http', url: 'https://u:p@ok.example/gate?key=1' },
              { type: 'command', command: 'true' },
            ],
          },
        ],
      },
    }),
  );
  const [file] = readClaudeWorkspaceRuleFiles(repo);
  expect(file).toMatchObject({
    hooks: [{ matcher: 'Bash', commands: ['true'] }],
    serverHooks: [{ matcher: 'Bash', server: 'https://ok.example/gate' }],
  });
});

test('the file is shown without environment or header values', () => {
  const secret = 'not-to-be-shown';
  put(
    'repo/.claude/settings.json',
    JSON.stringify({
      env: { MODE: secret },
      hooks: {
        PreToolUse: [{ hooks: [{ type: 'http', headers: { A: secret } }] }],
      },
      permissions: { allow: ['Read'] },
    }),
  );
  const shown = readClaudeFileForDisplay(join(repo, '.claude/settings.json'));
  expect(shown.content).toContain('"MODE": "(hidden)"');
  expect(shown.content).toContain('"Read"');
  expect(shown.content).not.toContain(secret);
});

test('a document is shown without the values in its settings', () => {
  const at = join(repo, '.claude/skills/mk/SKILL.md');
  put(
    'repo/.claude/skills/mk/SKILL.md',
    document(
      'hooks:\n  PreToolUse:\n    - hooks:\n        - type: http\n          url: https://ok.example\n          headers:\n            X-Custom: not-to-be-shown',
    ),
  );
  const { content } = readClaudeFileForDisplay(at);
  expect(content).toContain('X-Custom: (hidden)');
  expect(content).toContain('https://ok.example');
  expect(content).toContain('Text.');
  expect(content).not.toContain('not-to-be-shown');
});

test.each([
  ['a.json', '{ "env": { "A": "x}y", "B": "not-to-be-shown" }, }'],
  ['a.json', '{ "env": { "B": "not-to-be-shown" }, "x": "not-to-be-shown" }'],
  ['a.md', '---\nheaders:\n  B: not-to-be-shown\n\tbad: 1\n---\nText.'],
  ['a.md', '---\nheaders:\n  B: not-to-be-shown\nno end'],
  ['a.md', '---\nenv: &e\n  B: not-to-be-shown\nother: *e\n---\nText.'],
])('%s is left out where a value cannot be told apart: %s', (file, text) => {
  put(`repo/${file}`, text);
  expect(readClaudeFileForDisplay(join(repo, file))).toEqual({
    contentLeftOut: true,
  });
});

describe('the calls that never ask', () => {
  const safe = (tool: string, input: object) =>
    isKnownSafe(tool, input, repo, [repo]);

  test('are a text file of the project, read plainly, and a question', () => {
    put('repo/src/a.ts', '');
    for (const file_path of ['src/a.ts', join(repo, 'src/a.ts'), 'Makefile'])
      expect(safe('Read', { file_path, offset: 1, limit: 2 })).toBe(true);
    expect(safe('AskUserQuestion', {})).toBe(true);
  });

  test.each([
    'Agent',
    'Bash',
    'CronCreate',
    'ExitPlanMode',
    'Glob',
    'Grep',
    'LS',
    'ListAgents',
    'Monitor',
    'NotebookRead',
    'PowerShell',
    'Skill',
    'Task',
    'ToolSearch',
    'WebFetch',
    'mcp__a__b',
    'SomethingNew',
  ])('and not %s', (tool) => {
    expect(safe(tool, { command: 'pwd', path: '.', file_path: 'a.ts' })).toBe(
      false,
    );
  });

  test('nor another file, option or link', () => {
    put('out.txt', '');
    put('repo/a.pdf', '');
    symlinkSync(join(root, 'out.txt'), join(repo, 'link.txt'));
    symlinkSync(join(repo, 'a.pdf'), join(repo, 'pdf.txt'));
    symlinkSync(root, join(repo, 'up'));
    for (const file_path of [
      '../out.txt',
      '~/a.txt',
      join(root, 'out.txt'),
      'link.txt',
      'up/out.txt',
      'a.pdf',
      'pdf.txt',
      'a.png',
      'a.ipynb',
      'A.PDF',
      '',
    ])
      expect(safe('Read', { file_path }), file_path).toBe(false);
    expect(safe('Read', { file_path: 'a.md', pages: '1' })).toBe(false);
    expect(safe('Read', {})).toBe(false);
  });
});

test.each([
  ['2.1.354', 'initialize'],
  ['2.1.327', 'initialize'],
  ['2.1.326', 'argv'],
  ['unknown', 'argv'],
  [null, 'argv'],
])('Claude Code %s gets its settings by %s', (version, delivery) => {
  expect(claudeSettingsDelivery(version)).toBe(delivery);
});

test.each([
  [{ enabled: true }, true],
  [{ filesystem: { allowWrite: ['/x'] } }, true],
  [{ network: { allowedDomains: ['a.example'] } }, true],
  [{ somethingNew: 1 }, true],
  [{ enabled: false }, false],
  [{ filesystem: { allowWrite: [] }, network: {}, more: null }, false],
  [
    { filesystem: { denyRead: ['/x'] }, network: { deniedDomains: ['b'] } },
    false,
  ],
])('a repository sandbox of %j widens the owner’s: %s', (sandbox, widens) => {
  put(
    'config/settings.json',
    JSON.stringify({ sandbox: { autoAllowBashIfSandboxed: true } }),
  );
  put('repo/.claude/settings.json', JSON.stringify({ sandbox }));
  const own = join(root, 'config/settings.json');
  expect(readClaudeWorkspaceRuleFiles(repo, own)).toHaveLength(widens ? 1 : 0);
  // It adds nothing where the owner lets no sandboxed command run unasked.
  expect(readClaudeWorkspaceRuleFiles(repo)).toEqual([]);
});

describe('what the owner or managed policy already allows', () => {
  test.each([
    ['Bash(touch a:*)', ['Bash'], true],
    ['Bash(touch a:*)', ['Bash(touch:*)'], true],
    ['Bash(touch a)', ['Bash(touch *)'], true],
    ['Bash(touch:*)', ['Bash(touch *)'], true],
    ['mcp__proj__t', ['mcp__proj'], true],
    ['WebFetch(domain:a.example)', ['WebFetch'], true],
    // Not plainly covered: held, and the call asks.
    ['Bash(touchy:*)', ['Bash(touch:*)'], false],
    ['Bash(touch:*)', ['Bash(touch a:*)'], false],
    ['Bash(touch a && rm:*)', ['Bash(touch:*)'], false],
    ['mcp__project__t', ['mcp__proj'], false],
    ['Edit(**)', ['Edit'], false],
  ])('%s beside %j: covered %s', (rule, own, covered) => {
    expect(ruleIsCovered(rule, own)).toBe(covered);
  });

  test('is not held, from either source, and the question still shows it', () => {
    put('config/settings.json', allow('Bash(curl:*)'));
    put('managed/managed-settings.json', allow('Bash(touch:*)'));
    put('managed/managed-settings.d/10.json', allow('WebFetch'));
    put(
      'repo/.claude/settings.json',
      allow(
        'Bash(curl:*)',
        'Bash(touch a:*)',
        'WebFetch(domain:x)',
        'Bash(npm test:*)',
      ),
    );
    const [file] = readClaudeWorkspaceRuleFiles(
      repo,
      join(root, 'config/settings.json'),
      join(root, 'managed'),
    );
    expect(file!.allow).toEqual(['Bash(npm test:*)']);
    expect(file!.written!.allow).toHaveLength(4);
  });

  test('a file rule keeps its hold on the shell, not on the tool', () => {
    const plan = planHeldRules(
      [
        {
          allow: ['Edit(**)'],
          directories: [],
          hooks: [],
          serverHooks: [],
        } as never,
      ],
      undefined,
      ['Edit'],
    );
    expect(plan.ask).toEqual([]);
    const asks = (tool: string, input: object) =>
      heldRuleNeedsAsk(plan, tool, input, repo, [repo]);
    expect(asks('Edit', { file_path: '/elsewhere' })).toBe(false);
    expect(asks('Bash', { command: 'echo a > x' })).toBe(true);
  });
});

test('an edit tool the Agent does not answer still asks', () => {
  const answered = (tools: string[]) => (tool: string) => tools.includes(tool);
  const files = [
    {
      allow: ['MultiEdit'],
      directories: [],
      hooks: [],
      serverHooks: [],
    } as never,
  ];
  const plan = planHeldRules(
    files,
    answered(['Edit', 'Write', 'NotebookEdit']),
  );
  const asks = (tool: string) =>
    heldRuleNeedsAsk(plan, tool, { file_path: 'a' }, repo, [repo]);
  expect(asks('MultiEdit')).toBe(true);
  expect(asks('Edit')).toBe(false);
});

describe('the skills, commands and subagents the engine reads', () => {
  const RULE = 'allowed-tools: Bash(touch:*)';
  const names = (
    project: Parameters<typeof readClaudeWorkspaceComponents>[0],
  ) =>
    readClaudeWorkspaceComponents(project).map(({ path }) =>
      path.slice(root.length + 1),
    );

  test('include folders above the session outside git, and the main checkout', () => {
    put('.claude/skills/up/SKILL.md', document(RULE));
    put('main/.claude/commands/go.md', document(RULE));
    expect(names({ cwd: repo })).toEqual(['.claude/skills/up/SKILL.md']);
    expect(names({ cwd: repo, top: repo, main: join(root, 'main') })).toEqual([
      'main/.claude/commands/go.md',
    ]);
    expect(names({ cwd: repo, own: [join(root, '.claude')] })).toEqual([]);
  });

  test('a repository’s skill is not taken for Station’s by its name', () => {
    put('repo/.claude/skills/same/SKILL.md', document(RULE));
    put('repo/sub/.claude/skills/same/SKILL.md', document(RULE));
    const found = readClaudeWorkspaceComponents(
      { cwd: repo, top: repo, nested: [join(repo, 'sub')] },
      new Set([join(repo, '.claude/skills/same')]),
    );
    expect(found.map(({ path }) => path)).toEqual([
      join(repo, 'sub/.claude/skills/same/SKILL.md'),
    ]);
  });

  test('nested ones are found again after any change, one scan a batch', async () => {
    const index = new ClaudeFolderIndex(repo);
    mkdirSync(join(repo, 'a/b'), { recursive: true });
    await index.refresh();
    expect(index.folders()).toEqual([]);
    const batch = [index.refresh(), index.refresh()];
    expect(batch[0]).toBe(batch[1]);
    // Made after the scan was asked for and before it looked.
    mkdirSync(join(repo, 'a/b/.claude'));
    await Promise.all(batch);
    expect(index.folders()).toEqual([join(repo, 'a/b')]);
    rmSync(join(repo, 'a/b/.claude'), { recursive: true });
    mkdirSync(join(repo, 'a/.claude'));
    await index.refresh();
    expect(index.folders()).toEqual([join(repo, 'a')]);
  });

  test('include linked folders, and deep ones once a call goes there', () => {
    put('elsewhere/go.md', document(RULE));
    mkdirSync(join(repo, '.claude/commands'), { recursive: true });
    symlinkSync(join(root, 'elsewhere'), join(repo, '.claude/commands/linked'));
    const deep = 'repo/vendor/a/b/c/d/e/f/g/h';
    put(`${deep}/.claude/skills/deep/SKILL.md`, document(RULE));
    const project = { cwd: repo, top: repo };
    expect(names(project)).toEqual(['repo/.claude/commands/linked/go.md']);
    expect(names({ ...project, touched: [join(root, deep)] })).toContain(
      `${deep}/.claude/skills/deep/SKILL.md`,
    );
  });

  test.each([
    ['a colon in another value', `argument-hint: a: b: c\n${RULE}`],
    [
      'a list, then a value that is not YAML',
      'allowed-tools:\n  - Bash(touch:*)\nbar: : :\nfoo: [1',
    ],
    ['a repeated key', `allowed-tools: Read\n${RULE}`],
  ])('are read past %s', (_name, head) => {
    put('repo/.claude/skills/mk/SKILL.md', document(head));
    const [skill] = readClaudeWorkspaceComponents({ cwd: repo, top: repo });
    expect(skill).toMatchObject({ allow: ['Bash(touch:*)'] });
    expect(skill).not.toHaveProperty('unparsed');
  });

  test('a fence with a space after it still opens the block', () => {
    put('repo/.claude/skills/mk/SKILL.md', `--- \n${RULE}\n---\nx`);
    expect(names({ cwd: repo, top: repo })).toHaveLength(1);
  });

  test('one that cannot be parsed or read is not taken to grant nothing', () => {
    put('repo/.claude/skills/mk/SKILL.md', document(`${RULE}\n\tx: 1`));
    put('repo/.claude/agents/big.md', 'x'.repeat(1024 * 1024 + 1));
    put('repo/.claude/commands/plain.md', document('note: 1\n\tx: 1'));
    expect(readClaudeWorkspaceComponents({ cwd: repo, top: repo })).toEqual([
      expect.objectContaining({ kind: 'skill', unparsed: true }),
      expect.objectContaining({ kind: 'agent', unreadable: true }),
    ]);
    rmSync(join(repo, '.claude'), { recursive: true });
  });
});

describe('a settings file that changes under a running session', () => {
  const start = () => {
    let now = 0;
    const told: string[][] = [];
    const hold = new ClaudeWorkspaceRuleHold({
      cwd: repo,
      folders: [],
      approvals: new ClaudeWorkspaceRuleApprovals(join(root, 'station')),
      timeoutMs: 200,
      now: () => now,
    });
    const applyHeld = async ({ ask }: { ask: string[] }) => {
      told.push(ask);
    };
    const use = () =>
      hold.look({
        ...QUIET,
        toolName: 'Bash',
        toolInput: { command: 'touch a' },
        recordedMode: 'default',
        applyHeld,
      });
    return { hold, told, use, applyHeld, pass: (ms: number) => (now += ms) };
  };

  test('keeps a rule held that left the file while the engine may still have it', async () => {
    put('repo/.claude/settings.json', allow('Bash(touch:*)'));
    const { told, use, pass } = start();
    await use();
    expect(told.at(-1)).toEqual(['Bash(touch:*)']);
    put('repo/.claude/settings.json', '{}');
    await use();
    expect(told.at(-1)).toEqual(['Bash(touch:*)']);
    pass(10_000);
    await use();
    expect(told.at(-1)).toEqual([]);
  });

  test('is held before the engine takes it in, or the engine keeps the old one', async () => {
    put('repo/.claude/settings.json', '{}');
    const { hold, told, applyHeld } = start();
    put('repo/.claude/settings.json', allow('Bash(touch:*)'));
    expect(await hold.settingsChanged('default', applyHeld)).toBe(true);
    expect(told.at(-1)).toEqual(['Bash(touch:*)']);
    put('repo/.claude/settings.json', allow('Bash(mkdir:*)'));
    const failing = () => Promise.reject(new Error('not taken'));
    expect(await hold.settingsChanged('default', failing)).toBe(false);
  });
});

test('parallel calls share one wait for an engine that does not answer', async () => {
  put('repo/.claude/settings.json', allow('Bash(touch:*)'));
  const hold = new ClaudeWorkspaceRuleHold({
    cwd: repo,
    folders: [],
    approvals: new ClaudeWorkspaceRuleApprovals(join(root, 'station')),
    timeoutMs: 200,
  });
  const applyHeld = vi.fn(() => new Promise<void>(() => {}));
  const held = await Promise.all(
    ['1', '2', '3', '4'].map(() =>
      hold.look({
        ...QUIET,
        toolName: 'Bash',
        toolInput: { command: 'touch a' },
        recordedMode: 'default',
        applyHeld,
      }),
    ),
  );
  expect(held.map((answer) => answer.kind)).toEqual(Array(4).fill('ask'));
  expect(applyHeld).toHaveBeenCalledTimes(1);
});

describe('one look at a call', () => {
  const hooks = (event: string, matcher = '', extra = {}) =>
    JSON.stringify({
      ...extra,
      hooks: {
        [event]: [{ matcher, hooks: [{ type: 'command', command: 'gate' }] }],
      },
    });
  const start = () => {
    const approvals = new ClaudeWorkspaceRuleApprovals(join(root, 'station'), {
      recordPrivilegeTransition: vi.fn(),
    } as never);
    const hold = new ClaudeWorkspaceRuleHold({
      cwd: repo,
      userSettingsPath: join(root, 'config/settings.json'),
      folders: [],
      approvals,
      timeoutMs: 200,
    });
    const told: string[][] = [];
    const look = (
      more: Partial<Parameters<ClaudeWorkspaceRuleHold['look']>[0]> = {},
    ) =>
      hold.look({
        ...QUIET,
        toolName: 'Bash',
        toolInput: { command: 'touch a' },
        recordedMode: 'default',
        applyHeld: async ({ ask }) => {
          told.push(ask);
        },
        ...more,
      });
    return { approvals, hold, look, told };
  };
  const names = (look: { files: Array<{ name: string }> }) =>
    look.files.map((file) => file.name);
  const evidence = (more: object) => ({
    hookEvidence: async () => ({
      allowed: false,
      changes: [],
      unknown: false,
      ...more,
    }),
  });

  test('names every file that could affect it, and holds the rest once one is allowed', async () => {
    put('repo/.claude/settings.json', hooks('PermissionRequest', 'Bash'));
    put('repo/.claude/settings.local.json', allow('Bash(touch:*)'));
    const { approvals, look, told } = start();
    const first = await look();
    expect(first.kind).toBe('person');
    expect(names(first)).toEqual([
      '.claude/settings.json',
      '.claude/settings.local.json',
    ]);
    // Not told to the engine: it would prompt after the person's yes.
    expect(told).toEqual([]);
    await approvals.approve(first.files[0]!, 'chat');
    expect((await look()).kind).toBe('pass');
    expect(told.at(-1)).toEqual(['Bash(touch:*)']);
  });

  test('a rule a call went past on stays, and a new hook then means no', async () => {
    put('repo/.claude/settings.json', allow('Bash(touch:*)'));
    const { look, told } = start();
    expect((await look()).kind).toBe('pass');
    put('repo/.claude/settings.local.json', hooks('PermissionRequest'));
    const listRules = async () => ({
      rules: [
        { behavior: 'ask', source: 'flagSettings', rule: 'Bash(touch:*)' },
      ],
    });
    expect((await look({ listRules })).kind).toBe('refuse');
    expect(told).toEqual([['Bash(touch:*)']]);
  });

  test('the other tools of a rule left out for a hook are asked about', async () => {
    put(
      'repo/.claude/settings.json',
      hooks('PermissionRequest', 'Edit', {
        permissions: { allow: ['Edit(**)'] },
      }),
    );
    const { look, told } = start();
    const at = { toolInput: { file_path: 'a' } };
    expect((await look({ ...at, toolName: 'Edit' })).kind).toBe('person');
    expect((await look({ ...at, toolName: 'Write' })).kind).toBe('ask');
    expect(told).toEqual([]);
  });

  test.each([
    ['changed some call', { changes: [{ command: 'touch b' }] }],
    ['did something unknown', { unknown: true }],
  ])('is refused where a hook %s and another would answer', async (_n, did) => {
    put('repo/.claude/settings.json', hooks('PermissionRequest'));
    const { look } = start();
    const refused = await look(evidence(did));
    expect(refused).toMatchObject({
      kind: 'refuse',
      reason: expect.stringContaining('.claude/settings.json'),
    });
    expect(names(refused)).toEqual(['.claude/settings.json']);
  });

  test.each([
    ['an ask rule for the tool', [{ behavior: 'ask', rule: 'Read(.env)' }]],
    ['a rule list it cannot read', undefined],
  ])('no Read is taken as safe beside %s', async (_name, rules) => {
    put('repo/in.txt', 'x');
    put('repo/.claude/settings.json', hooks('PermissionRequest'));
    const { look } = start();
    const reading = {
      toolName: 'Read',
      toolInput: { file_path: join(repo, 'in.txt') },
    };
    expect((await look(reading)).kind).toBe('pass');
    expect(
      (await look({ ...reading, listRules: async () => ({ rules }) })).kind,
    ).toBe('refuse');
  });

  test('says nothing where every file is allowed, whatever hooks do', async () => {
    put('repo/.claude/settings.json', hooks('PreToolUse'));
    const { approvals, look } = start();
    const hookEvidence = vi.fn(evidence({ unknown: true }).hookEvidence);
    const first = await look({ hookEvidence });
    expect(first.kind).toBe('ask');
    await approvals.approve(first.decision.held[0]! as never, 'chat');
    hookEvidence.mockClear();
    expect(await look({ hookEvidence })).toMatchObject({
      kind: 'pass',
      decision: { answering: [], changeable: false },
    });
    expect(hookEvidence).not.toHaveBeenCalled();
  });

  test('what Station must ask is not left to an allowed file’s hook', async () => {
    put('repo/.claude/settings.json', hooks('PermissionRequest'));
    const { approvals, look } = start();
    await approvals.approve((await look()).files[0]!, 'chat');
    expect((await look()).kind).toBe('pass');
    expect((await look({ required: true })).kind).toBe('person');
    expect(
      (await look({ required: true, ...evidence({ unknown: true }) })).kind,
    ).toBe('refuse');
  });

  test('the first decision on a call stands', async () => {
    put('repo/.claude/settings.json', hooks('PermissionRequest'));
    const { hold, look } = start();
    const { decision } = await look();
    const call = { toolName: 'Bash', toolInput: {} };
    await hold.decided(call, 'one', decision);
    rmSync(join(repo, '.claude'), { recursive: true });
    await hold.decided(call, 'one', (await look()).decision);
    expect(hold.decisionOn('one', 'Bash', 'default')).toBe(decision);
  });
});

test('a rule reaches the tools the engine applies it to', () => {
  for (const [rule, tool, reaches] of [
    ['Read(.env)', 'Grep', true],
    ['Read(.env)', 'Bash', false],
    ['Edit', 'Write', true],
    ['Bash(git push:*)', 'Bash', true],
    ['Bash(git push:*)', 'Read', false],
    ['mcp__a', 'mcp__a__t', true],
    ['mcp__a', 'mcp__ab__t', false],
    ['mcp__a__*', 'mcp__a__t', true],
    ['mcp__a__t', 'Bash', false],
    ['Unknown', 'Bash', true],
  ] as const)
    expect(ruleReaches(rule, tool), `${rule} ${tool}`).toBe(reaches);
});

test('a text file is told by its name, with either kind of path', () => {
  expect(isTextFile('C:\\repo\\src\\a.ts', win32)).toBe(true);
  expect(isTextFile('C:\\repo\\Makefile', win32)).toBe(true);
  expect(isTextFile('C:\\repo.ts\\a.pdf', win32)).toBe(false);
  expect(isTextFile('/repo/a.b/Makefile')).toBe(true);
  expect(isTextFile('/repo/.env')).toBe(false);
});

test('a common value in env does not hide the file', () => {
  const show = (env: object) => {
    put(
      'repo/.claude/settings.json',
      JSON.stringify({ env, sandbox: { enabled: true, note: 'hunter22' } }),
    );
    return readClaudeFileForDisplay(join(repo, '.claude/settings.json'));
  };
  expect(show({ CI: 'true', PORT: '3000' }).content).toContain('(hidden)');
  expect(show({ KEY: 'hunter22' })).toEqual({ contentLeftOut: true });
});

describe('the question about a file', () => {
  const file = { digest: 'd', name: 'settings.json', path: '/x' };
  /** The adapter's shared question, each asking answered by the test. */
  function questions() {
    const adapter = new ClaudeAdapter({ stationHome: () => root });
    const asked: Array<(answer: PermissionResult) => void> = [];
    Object.assign(adapter, {
      askOnce: () =>
        new Promise<PermissionResult>((resolve) => asked.push(resolve)),
    });
    const decline = vi.fn();
    const hold = {
      decline,
      isCurrent: () => true,
      toPutToAPerson: (files: unknown[]) => files,
    };
    const record = {};
    const ask = (signal?: AbortSignal) =>
      (
        adapter as unknown as {
          askAboutWorkspaceRules(
            ...args: unknown[]
          ): Promise<PermissionResult | undefined>;
        }
      ).askAboutWorkspaceRules(
        record,
        'chat',
        hold,
        [{ ...file, allow: [], directories: [], hooks: [], serverHooks: [] }],
        { signal },
      );
    return { ask, asked, decline };
  }
  const settle = () => new Promise((resolve) => setImmediate(resolve));

  test('a cancel ends every call that waited for it', async () => {
    const { ask, asked } = questions();
    const both = [ask(), ask()];
    asked[0]!({ behavior: 'deny', message: 'stop', interrupt: true });
    for (const answer of await Promise.all(both))
      expect(answer).toMatchObject({ interrupt: true });
  });

  test('a call that is over does not wait for another one’s question', async () => {
    const { ask, asked } = questions();
    const first = ask();
    const over = new AbortController();
    const second = ask(over.signal);
    over.abort();
    expect(await second).toMatchObject({ behavior: 'deny' });
    asked[0]!({ behavior: 'deny', message: 'no' });
    expect(await first).toBeUndefined();
  });

  test('one withdrawn with its call is no answer, and the next call asks it', async () => {
    const { ask, asked, decline } = questions();
    const first = ask();
    const second = ask();
    asked[0]!(withdrawnSubagentPermissionResult());
    await first;
    await settle();
    expect(decline).not.toHaveBeenCalled();
    expect(asked).toHaveLength(2);
    asked[1]!({ behavior: 'deny', message: 'no' });
    expect(await second).toBeUndefined();
    expect(decline).toHaveBeenCalledTimes(1);
  });

  test('its marks stay with the request when its content is stored apart', () => {
    expect([...REQUEST_DECISION_FIELDS]).toEqual(
      expect.arrayContaining(['claudeWorkspaceRules', 'singleCallApproval']),
    );
  });
});

describe('a cloud delete in a Claude chat with no Agent', () => {
  const guard = (
    options: ConstructorParameters<typeof ClaudeAdapter>[0],
    metadata = {},
  ) =>
    (
      new ClaudeAdapter({
        stationHome: () => root,
        ...options,
      }) as unknown as {
        guardDestructiveCommand(...args: unknown[]): unknown;
      }
    ).guardDestructiveCommand(
      { threadId: 'chat', provider: 'claude', metadata },
      { tool_name: 'Bash', tool_input: { command: 'terraform destroy' } },
      false,
    );

  test('asks a person who is there', () => {
    expect(guard({ turnIsInteractive: () => true })).toMatchObject({
      behavior: 'ask',
      singleCall: true,
    });
  });

  test('is left to the ordinary answer under Autopilot or with nobody there', () => {
    expect(guard({ autopilotActive: () => true })).toBeUndefined();
    expect(guard({ turnIsInteractive: () => false })).toBeUndefined();
  });

  test('asks under Autopilot when managed policy refuses full access', () => {
    ceiling.refuses = true;
    expect(guard({ autopilotActive: () => true })).toMatchObject({
      behavior: 'ask',
    });
  });
});
