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
import { dirname, join } from 'node:path';
import type { PermissionResult } from '@anthropic-ai/claude-agent-sdk';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';

const ceiling = vi.hoisted(() => ({ refuses: false }));
vi.mock('../../security/managed-approval-ceiling.js', async (original) => ({
  ...(await original<object>()),
  managedCeilingRefuses: () => ceiling.refuses,
}));

import { REQUEST_DECISION_FIELDS } from '../../services/orchestration/event-content-spill.js';
import { ClaudeAdapter } from '../adapters/claude-adapter.js';
import { withdrawnSubagentPermissionResult } from '../adapters/claude-adapter-events.js';
import { readClaudeWorkspaceComponents } from '../adapters/claude-workspace-components.js';
import {
  ClaudeWorkspaceRuleApprovals,
  ClaudeWorkspaceRuleHold,
  heldRuleNeedsAsk,
  planHeldRules,
  readClaudeWorkspaceRuleFiles,
  ruleIsCovered,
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
    { allow: ['Read', 'Write'], directories: [] } as never,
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
      [{ allow: ['Edit(**)'], directories: [] } as never],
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
  const files = [{ allow: ['MultiEdit'], directories: [] } as never];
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
      hold.beforeTool({
        toolName: 'Bash',
        toolInput: { command: 'touch a' },
        toolUseId: `call-${told.length}`,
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
    ['1', '2', '3', '4'].map((toolUseId) =>
      hold.beforeTool({
        toolName: 'Bash',
        toolInput: { command: 'touch a' },
        toolUseId,
        recordedMode: 'default',
        applyHeld,
      }),
    ),
  );
  expect(held.map((answer) => answer?.kind)).toEqual(Array(4).fill('ask'));
  expect(applyHeld).toHaveBeenCalledTimes(1);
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
        [{ ...file, allow: [], directories: [], hooks: [] }],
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
