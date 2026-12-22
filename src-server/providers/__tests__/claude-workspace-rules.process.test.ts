/**
 * #6861 and #256 against the real engine. The real `ClaudeAdapter` runs the
 * real Agent SDK and the Claude Code binary bundled with it; only the
 * Messages API is a loopback stand-in, which asks for the one tool call each
 * prompt names. What ran is read from the disk and from the engine's own tool
 * result, and what was asked from the requests the adapter published.
 */
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import type { Options, Query } from '@anthropic-ai/claude-agent-sdk';
import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { bundledClaudeExecutable } from '../../../scripts/bench/station-weight.mjs';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import { SecurityAuditLog } from '../../security/security-audit-log.js';

const engine = bundledClaudeExecutable();
const live = vi.hoisted(() => ({
  env: {} as Record<string, string>,
  query: undefined as unknown,
}));

vi.mock('@anthropic-ai/claude-agent-sdk', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@anthropic-ai/claude-agent-sdk')>();
  return {
    ...actual,
    // Only where the engine finds its binary, account and model is replaced.
    query: (args: { prompt: never; options: Options }) => {
      live.query = actual.query({
        ...args,
        options: {
          ...args.options,
          pathToClaudeCodeExecutable: engine!,
          env: live.env,
        },
      });
      return live.query;
    },
  };
});
vi.mock('../auth/cli-auth.js', () => ({
  buildCliRuntimePrerequisites: vi.fn(),
  augmentedSpawnEnv: vi.fn(),
  findCliBinaryAsync: vi.fn().mockResolvedValue(null),
  runCliCommand: vi.fn().mockResolvedValue(null),
}));

import { ClaudeAdapter } from '../adapters/claude-adapter.js';

const makeTempDir = trackTempDirs();
type Tool = { name: string; input: Record<string, unknown> };
type Opened = Extract<CanonicalRuntimeEvent, { method: 'request.opened' }>;
type Answer = 'accept' | 'acceptForSession' | 'decline';

const bash = (command: string): Tool => ({
  name: 'Bash',
  input: { command, description: 'test' },
});
const read = (file_path: string): Tool => ({
  name: 'Read',
  input: { file_path },
});

let server: Server;
let requests: string[];

beforeEach(async () => {
  requests = [];
  let sequence = 0;
  server = createServer((request, response) => {
    let text = '';
    request.on('data', (chunk) => {
      text += chunk;
    });
    request.on('end', () => {
      if (!request.url?.startsWith('/v1/messages')) {
        response.writeHead(404).end();
        return;
      }
      const body = JSON.parse(text);
      requests.push(text);
      const last = body.messages.findLast(
        (message: { role: string }) => message.role === 'user',
      );
      const blocks =
        typeof last.content === 'string'
          ? [{ type: 'text', text: last.content }]
          : last.content;
      // An earlier turn's result can lead the message that carries this prompt.
      const latest = blocks.slice(
        blocks.findLastIndex(
          (block: { type: string }) => block.type === 'tool_result',
        ) + 1,
      );
      const asked = /TOOL<<(.*)>>/s.exec(
        latest.map((block: { text?: string }) => block.text ?? '').join('\n'),
      );
      const tool: Tool | undefined = asked ? JSON.parse(asked[1]!) : undefined;
      sequence += 1;
      const events: Array<[string, Record<string, unknown>]> = [
        [
          'message_start',
          {
            message: {
              id: `msg_${sequence}`,
              type: 'message',
              role: 'assistant',
              model: body.model,
              content: [],
              stop_reason: null,
              stop_sequence: null,
              usage: { input_tokens: 1, output_tokens: 1 },
            },
          },
        ],
        [
          'content_block_start',
          {
            index: 0,
            content_block: tool
              ? {
                  type: 'tool_use',
                  id: `toolu_${sequence}`,
                  name: tool.name,
                  input: {},
                }
              : { type: 'text', text: '' },
          },
        ],
        [
          'content_block_delta',
          {
            index: 0,
            delta: tool
              ? {
                  type: 'input_json_delta',
                  partial_json: JSON.stringify(tool.input),
                }
              : { type: 'text_delta', text: 'done' },
          },
        ],
        ['content_block_stop', { index: 0 }],
        [
          'message_delta',
          {
            delta: {
              stop_reason: tool ? 'tool_use' : 'end_turn',
              stop_sequence: null,
            },
            usage: { output_tokens: 1 },
          },
        ],
        ['message_stop', {}],
      ];
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const [type, data] of events)
        response.write(
          `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`,
        );
      response.end();
    });
  });
  await new Promise<void>((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve()),
  );
});
afterEach(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  vi.unstubAllEnvs();
});

interface Settings {
  project?: Record<string, unknown>;
  local?: Record<string, unknown>;
  user?: Record<string, unknown>;
}

function workspace(settings: Settings) {
  const root = realpathSync(makeTempDir('station-workspace-rules-'));
  const repo = join(root, 'repo');
  const config = join(root, 'config');
  const home = join(root, 'station');
  mkdirSync(join(repo, '.claude'), { recursive: true });
  mkdirSync(config);
  mkdirSync(home, { mode: 0o700 });
  writeFileSync(join(repo, 'CLAUDE.md'), 'MARK-CLAUDE-MD');
  writeFileSync(join(repo, 'in.txt'), 'inside');
  writeFileSync(join(root, 'out.txt'), 'outside');
  const write = (file: string, value: unknown) =>
    writeFileSync(join(repo, '.claude', file), JSON.stringify(value));
  write('settings.json', settings.project ?? {});
  if (settings.local) write('settings.local.json', settings.local);
  writeFileSync(
    join(config, 'settings.json'),
    JSON.stringify(settings.user ?? {}),
  );
  // Project settings apply only in a folder the person trusted.
  writeFileSync(
    join(config, '.claude.json'),
    JSON.stringify({
      hasCompletedOnboarding: true,
      projects: { [repo]: { hasTrustDialogAccepted: true } },
    }),
  );
  live.env = {
    PATH: process.env.PATH ?? '',
    HOME: root,
    TMPDIR: root,
    CLAUDE_CONFIG_DIR: config,
    ANTHROPIC_BASE_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    ANTHROPIC_API_KEY: 'station-test-key',
    DISABLE_TELEMETRY: '1',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  };
  vi.stubEnv('CLAUDE_CONFIG_DIR', config);
  return { root, repo, home, write };
}

/** A session through the adapter; `run` is one turn with one tool call. */
async function session(
  fixture: { repo: string; home: string },
  approvalMode: 'ask' | 'auto' | 'never' = 'ask',
) {
  const adapter = new ClaudeAdapter({ stationHome: () => fixture.home });
  const threadId = `rules-${Math.random().toString(36).slice(2)}`;
  const events = adapter.streamEvents()[Symbol.asyncIterator]();
  await adapter.startSession({
    provider: 'claude',
    threadId,
    cwd: fixture.repo,
    modelOptions: { approvalMode },
    ...(approvalMode === 'never' ? { confinement: 'host' as const } : {}),
  });
  const run = async (
    tool: Tool,
    answer: (request: Opened) => Answer = () => 'decline',
  ) => {
    const asked: Opened[] = [];
    let result = '';
    const seen = requests.length;
    await adapter.sendTurn({
      threadId,
      input: `TOOL<<${JSON.stringify(tool)}>>`,
      modelOptions: { approvalMode },
    } as never);
    for (;;) {
      const { value, done } = await events.next();
      if (done) throw new Error('the session ended before the turn did');
      if (value.method === 'request.opened') {
        asked.push(value);
        await adapter.respondToRequest(
          threadId,
          value.requestId,
          answer(value),
        );
      }
      if (value.method === 'tool.completed') result = JSON.stringify(value);
      if (value.method === 'turn.completed' || value.method === 'turn.aborted')
        break;
    }
    return {
      asked: asked.map((request) => String(request.payload?.toolName)),
      requests: asked,
      result,
      sent: requests.slice(seen).join('\n'),
    };
  };
  return { run, adapter, stop: () => adapter.stopAll() };
}

const FILE = 'ClaudeWorkspaceRules';
const allowFile = (request: Opened): Answer =>
  request.payload?.toolName === FILE ? 'accept' : 'decline';

describe.skipIf(!engine)(
  'a repository’s Claude allow rules in Ask mode',
  () => {
    test('are held in both files while the rest of those files applies', async () => {
      const fixture = workspace({
        project: {
          permissions: {
            allow: ['Bash(touch:*)', 'Read', 'mcp__proj__t'],
            deny: ['Bash(rmdir:*)'],
            ask: ['Bash(chmod:*)'],
          },
          enabledMcpjsonServers: ['proj'],
          env: { PROJ_ENV: 'from-project' },
          hooks: {
            UserPromptSubmit: [
              { hooks: [{ type: 'command', command: 'echo ok > hook-ran' }] },
            ],
          },
        },
        local: { permissions: { allow: ['Bash(mkdir:*)'] } },
      });
      const mcp = join(fixture.root, 'mcp.mjs');
      writeFileSync(
        mcp,
        `import { createInterface } from 'node:readline';
createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  const result =
    method === 'initialize'
      ? { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'proj', version: '1' } }
      : method === 'tools/list'
        ? { tools: [{ name: 't', inputSchema: { type: 'object' } }] }
        : { content: [{ type: 'text', text: 'ran' }] };
  console.log(JSON.stringify({ jsonrpc: '2.0', id, result }));
});`,
      );
      writeFileSync(
        join(fixture.repo, '.mcp.json'),
        JSON.stringify({
          mcpServers: { proj: { command: process.execPath, args: [mcp] } },
        }),
      );
      const { run, stop } = await session(fixture);
      try {
        // Nothing is put to the person until a held rule would matter.
        const first = await run(read(join(fixture.repo, 'in.txt')));
        expect(first.asked).toEqual([]);
        expect(first.sent).toContain('inside');
        expect(first.sent).toContain('MARK-CLAUDE-MD');
        expect((await run(bash('ls'))).asked).toEqual([]);

        const touch = await run(bash('touch a'));
        expect(touch.asked).toEqual([FILE, FILE, 'Bash']);
        expect(touch.requests[0]?.title).toContain('.claude/settings.json');
        expect(touch.requests[1]?.title).toContain(
          '.claude/settings.local.json',
        );
        expect(touch.requests[0]?.payload).toMatchObject({
          singleCallApproval: true,
          toolInput: { allow: ['Bash(touch:*)', 'Read', 'mcp__proj__t'] },
        });
        expect(existsSync(join(fixture.repo, 'a'))).toBe(false);

        // Declined files are not asked about again; their rules stay held.
        expect((await run(bash('mkdir b'))).asked).toEqual(['Bash']);
        expect(existsSync(join(fixture.repo, 'b'))).toBe(false);
        expect((await run(bash('ls && touch c'))).asked).toEqual(['Bash']);
        expect((await run(read(join(fixture.root, 'out.txt')))).asked).toEqual([
          'Read',
        ]);
        expect((await run({ name: 'mcp__proj__t', input: {} })).asked).toEqual([
          'mcp__proj__t',
        ]);
        // The files' own deny and ask rules.
        const denied = await run(bash('rmdir zz'), () => 'accept');
        expect(denied.asked).toEqual([]);
        expect(denied.result).toContain('has been denied');
        expect((await run(bash('chmod 644 in.txt'))).asked).toEqual(['Bash']);

        const query = live.query as Query;
        expect(
          (await query.getContextUsage()).memoryFiles.map(({ type }) => type),
        ).toContain('Project');
        expect(
          (await query.mcpServerStatus()).map(
            ({ name, status }) => `${name}:${status}`,
          ),
        ).toContain('proj:connected');
        expect(existsSync(join(fixture.repo, 'hook-ran'))).toBe(true);
        expect(
          (await run(bash('printenv PROJ_ENV'), () => 'accept')).result,
        ).toContain('from-project');
      } finally {
        await stop();
      }
    }, 120_000);

    test('run once a person approves the file, and are held again when it changes', async () => {
      const fixture = workspace({
        project: { permissions: { allow: ['Bash(touch:*)'] } },
      });
      const first = await session(fixture);
      try {
        expect((await first.run(bash('touch a'), allowFile)).asked).toEqual([
          FILE,
          'Bash',
        ]);
        expect((await first.run(bash('touch b'))).asked).toEqual([]);
        expect(existsSync(join(fixture.repo, 'b'))).toBe(true);

        // The same rule in a file with any other content is another file.
        fixture.write('settings.json', {
          permissions: { allow: ['Bash(touch:*)', 'Bash(mkdir:*)'] },
        });
        await vi.waitFor(
          async () =>
            expect((await first.run(bash('mkdir c'))).asked.at(-1)).toBe(
              'Bash',
            ),
          { timeout: 10_000 },
        );
        expect((await first.run(bash('touch d'))).asked).toEqual(['Bash']);
        expect(existsSync(join(fixture.repo, 'd'))).toBe(false);
      } finally {
        await first.stop();
      }
      // The approval is kept for that content across sessions.
      fixture.write('settings.json', {
        permissions: { allow: ['Bash(touch:*)'] },
      });
      const second = await session(fixture);
      try {
        expect((await second.run(bash('touch e'))).asked).toEqual([]);
        expect(existsSync(join(fixture.repo, 'e'))).toBe(true);
      } finally {
        await second.stop();
      }
      expect(
        new SecurityAuditLog(fixture.home).readRecentEvents(),
      ).toMatchObject([
        { category: 'approval', action: 'claude-workspace-rules.approved' },
      ]);
    }, 120_000);

    test('hold what a file rule lets a shell command reach', async () => {
      const fixture = workspace({});
      fixture.write('settings.json', {
        permissions: { allow: [`Read(/${fixture.root}/**)`, 'Edit(**)'] },
      });
      symlinkSync(
        join(fixture.root, 'out.txt'),
        join(fixture.repo, 'link.txt'),
      );
      const { run, stop } = await session(fixture);
      try {
        await run(bash(`cat ${fixture.root}/out.txt`));
        for (const command of [
          `cat ${fixture.root}/out.txt`,
          'cat ../out.txt',
          'cat link.txt',
          'echo x > written',
        ])
          expect((await run(bash(command))).asked, command).toEqual(['Bash']);
        expect(existsSync(join(fixture.repo, 'written'))).toBe(false);
        for (const command of ['cat in.txt', 'ls 2>/dev/null'])
          expect((await run(bash(command))).asked, command).toEqual([]);
        expect((await run(read(join(fixture.repo, 'in.txt')))).asked).toEqual(
          [],
        );
      } finally {
        await stop();
      }
    }, 120_000);

    test('hold the extra folders a file opens for reading', async () => {
      const fixture = workspace({});
      fixture.write('settings.json', {
        permissions: { additionalDirectories: [fixture.root] },
      });
      const { run, stop } = await session(fixture);
      try {
        const held = await run(read(join(fixture.root, 'out.txt')), allowFile);
        expect(held.asked).toEqual([FILE, 'Read']);
        expect(held.sent).not.toContain('outside');
        expect((await run(read(join(fixture.root, 'out.txt')))).asked).toEqual(
          [],
        );
      } finally {
        await stop();
      }
    }, 120_000);

    test.skipIf(process.platform !== 'darwin')(
      'hold sandboxed commands a file lets run unasked',
      async () => {
        const fixture = workspace({
          project: {
            sandbox: { enabled: true, autoAllowBashIfSandboxed: true },
          },
        });
        const { run, stop } = await session(fixture);
        try {
          expect((await run(bash('touch a'), allowFile)).asked).toEqual([
            FILE,
            'Bash',
          ]);
          expect((await run(bash('touch b'))).asked).toEqual([]);
        } finally {
          await stop();
        }
      },
      120_000,
    );

    test('are left alone in Auto, and never cover a rule the person has too', async () => {
      const auto = workspace({
        project: { permissions: { allow: ['Bash(touch:*)'] } },
      });
      const first = await session(auto, 'auto');
      try {
        expect((await first.run(bash('touch a'))).asked).toEqual([]);
        expect(existsSync(join(auto.repo, 'a'))).toBe(true);
      } finally {
        await first.stop();
      }
      const own = workspace({
        project: { permissions: { allow: ['Bash(touch:*)', 'Bash(mkdir:*)'] } },
        user: { permissions: { allow: ['Bash(touch:*)'] } },
      });
      const second = await session(own);
      try {
        expect((await second.run(bash('touch a'))).asked).toEqual([]);
        expect((await second.run(bash('mkdir b'))).asked).toEqual([
          FILE,
          'Bash',
        ]);
      } finally {
        await second.stop();
      }
    }, 120_000);

    test('in a linked worktree include the main checkout’s local file', async () => {
      const fixture = workspace({});
      const git = (...args: string[]) =>
        execFileSync(
          'git',
          ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args],
          { cwd: fixture.repo, stdio: 'ignore', windowsHide: true },
        );
      git('init');
      git('add', '.');
      git('commit', '-m', 'fixture');
      const linked = join(fixture.root, 'linked');
      git('worktree', 'add', linked);
      fixture.write('settings.local.json', {
        permissions: { allow: ['Bash(touch:*)'] },
      });
      const { run, stop } = await session({ ...fixture, repo: linked });
      try {
        expect((await run(bash('touch a'))).asked).toEqual([FILE, 'Bash']);
        expect(existsSync(join(linked, 'a'))).toBe(false);
      } finally {
        await stop();
      }
    }, 120_000);
  },
);

describe.skipIf(!engine)('destructive commands in a Claude session', () => {
  // The target is the test's own HOME, so a guard that failed would delete
  // only the fixture: the engine runs with that HOME and full access.
  test('a home wipe is refused under full access and recorded', async () => {
    const fixture = workspace({});
    vi.stubEnv('HOME', fixture.root);
    const { run, stop } = await session(fixture, 'never');
    try {
      const refused = await run(bash('sudo -n true; rm -rf "$HOME"/'));
      expect(refused.asked).toEqual([]);
      expect(refused.result).toContain('Station refuses this in every');
      expect(readFileSync(join(fixture.root, 'out.txt'), 'utf8')).toBe(
        'outside',
      );
      mkdirSync(join(fixture.repo, 'build'));
      expect((await run(bash('rm -rf ./build'))).asked).toEqual([]);
      expect(existsSync(join(fixture.repo, 'build'))).toBe(false);
    } finally {
      await stop();
    }
    await vi.waitFor(() =>
      expect(
        new SecurityAuditLog(fixture.home).readRecentEvents(),
      ).toMatchObject([
        {
          category: 'policy',
          action: 'destructive-command.refused',
          actor: 'agent:none',
          subject: expect.stringContaining('conversation:rules-'),
          detail: expect.stringContaining('rule=wipe-rm tool=Bash'),
        },
      ]),
    );
  }, 120_000);

  test('a cloud delete asks each time in Ask, even past a rule and a session grant', async () => {
    const fixture = workspace({
      user: { permissions: { allow: ['Bash(terraform:*)'] } },
    });
    const { run, stop } = await session(fixture);
    try {
      const command = bash('terraform destroy -auto-approve');
      const first = await run(command);
      expect(first.asked).toEqual(['Bash']);
      expect(first.requests[0]?.payload).toMatchObject({
        singleCallApproval: true,
        decisionReason: expect.stringContaining('cannot be restored'),
      });
      await run(bash('printenv HOME'), () => 'acceptForSession');
      expect((await run(bash('printenv TMPDIR'))).asked).toEqual([]);
      expect((await run(command)).asked).toEqual(['Bash']);
    } finally {
      await stop();
    }
  }, 120_000);
});
