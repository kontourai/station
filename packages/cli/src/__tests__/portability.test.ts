import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  failFixtureArgumentUrlIteration,
  fixtureArgumentSecret,
  legacyArgumentCases,
} from '../../../contracts/src/__tests__/tool-server-arguments.fixture.js';

vi.mock(
  '@kontourai/station-shared/lifecycle-events',
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import('@kontourai/station-shared/lifecycle-events')
      >();
    return {
      ...actual,
      acquireFileMutationLock: (path: string) =>
        actual.acquireFileMutationLock(path, {
          birthFingerprint: (pid) => `test-birth-${pid}`,
        }),
    };
  },
);

describe('portability commands', () => {
  let home: string;
  let cwd: string;
  const extraDirs: string[] = [];
  const originalHome = process.env.STATION_HOME;

  beforeEach(() => {
    vi.resetModules();
    vi.restoreAllMocks();
    home = mkdtempSync(join(tmpdir(), 'station-portability-home-'));
    cwd = mkdtempSync(join(tmpdir(), 'station-portability-cwd-'));
    process.env.STATION_HOME = home;
  });

  afterEach(() => {
    process.env.STATION_HOME = originalHome;
    rmSync(home, { recursive: true, force: true });
    rmSync(cwd, { recursive: true, force: true });
    for (const dir of extraDirs.splice(0, extraDirs.length)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('integration import ignores supplied trust policy and history', async () => {
    const { writeIntegration, listIntegrations } = await import(
      '../commands/portability-io.js'
    );
    const initial = {
      id: 'mail',
      kind: 'mcp',
      command: 'mail',
      contentTrust: 'untrusted',
    } as const;
    await writeIntegration('mail', initial, home);
    await writeIntegration(
      'mail',
      {
        ...initial,
        contentTrust: 'trusted',
        trustReadOnlyHints: true,
        untrustedContentPermissions: { default: 'allow' },
        untrustedContentChanges: [
          { at: '2000-01-01T00:00:00.000Z', by: 'forged' },
        ],
      },
      home,
    );
    const [value] = listIntegrations(home);
    expect(value.contentTrust).toBe('trusted');
    expect(value.trustReadOnlyHints).toBeUndefined();
    expect(value.untrustedContentPermissions).toBeUndefined();
    expect(
      (value.untrustedContentChanges ?? []).some(
        (row: { by?: string }) => row.by === 'forged',
      ),
    ).toBe(false);
  });

  test('integration import keeps the existing person choice', async () => {
    const { writeIntegration, listIntegrations } = await import(
      '../commands/portability-io.js'
    );
    const dir = join(home, 'integrations', 'mail');
    mkdirSync(dir, { recursive: true });
    const history = [
      {
        at: '2026-01-01T00:00:00Z',
        by: 'person',
        contentTrust: 'untrusted',
        permissions: { default: 'deny' },
      },
    ];
    writeFileSync(
      join(dir, 'integration.json'),
      JSON.stringify({
        id: 'mail',
        kind: 'mcp',
        command: 'old',
        contentTrust: 'untrusted',
        untrustedContentPermissions: { default: 'deny' },
        untrustedContentChanges: history,
        untrustedContentPersonOwned: ['contentTrust', 'permissions'],
      }),
    );
    await writeIntegration(
      'mail',
      {
        id: 'mail',
        kind: 'mcp',
        command: 'new',
        contentTrust: 'trusted',
        trustReadOnlyHints: true,
        untrustedContentPermissions: { default: 'allow' },
      },
      home,
    );
    const [value] = listIntegrations(home);
    expect(value.contentTrust).toBe('untrusted');
    expect(value.untrustedContentPermissions).toEqual({ default: 'deny' });
    expect(value.trustReadOnlyHints).toBeUndefined();
    expect(value.untrustedContentChanges).toEqual(history);
  });

  test('export writes an AGENTS.md document with the Station machine block', async () => {
    mkdirSync(join(home, 'config'), { recursive: true });
    mkdirSync(join(home, 'agents', 'writer'), { recursive: true });
    mkdirSync(join(home, 'integrations', 'filesystem'), { recursive: true });

    writeFileSync(
      join(home, 'config', 'app.json'),
      JSON.stringify(
        {
          defaultModel: 'gpt-5.4',
          invokeModel: 'invoke-model',
          structureModel: 'structure-model',
          systemPrompt: 'Be helpful',
        },
        null,
        2,
      ),
    );
    writeFileSync(
      join(home, 'agents', 'writer', 'agent.json'),
      JSON.stringify(
        {
          name: 'Writer',
          prompt: 'Write clearly',
          tools: { mcpServers: ['filesystem'] },
        },
        null,
        2,
      ),
    );
    writeFileSync(
      join(home, 'integrations', 'filesystem', 'integration.json'),
      JSON.stringify(
        {
          id: 'filesystem',
          kind: 'mcp',
          transport: 'stdio',
          command: 'node',
          args: ['server.js'],
          env: { SECRET: 'redacted' },
        },
        null,
        2,
      ),
    );

    const { exportConfig } = await import('../commands/export.js');
    const output = exportConfig({
      format: 'agents-md',
      output: join(cwd, 'AGENTS.md'),
      projectHome: home,
    });

    expect(existsSync(join(cwd, 'AGENTS.md'))).toBe(true);
    expect(output).toContain('<!-- STATION:EXPORT:START -->');
    expect(
      [...output.matchAll(/^##\s+(.*)$/gm)].map(([, heading]) => heading),
    ).toEqual([
      'Workspace Guidance',
      'Managed Agents',
      'MCP Tool Expectations',
      'Loss Report',
    ]);
    const document = JSON.parse(output.match(/```json\s*([\s\S]*?)\s*```/)![1]);
    expect(document.guidance.workspace.systemPrompt).toBe('Be helpful');
    expect(document.losses).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'omitted-field',
          path: 'defaultModel',
        }),
      ]),
    );
  });

  test('import restores canonical config, writes notes, and appends import ledger', async () => {
    const agentsMdPath = join(cwd, 'AGENTS.md');
    writeFileSync(
      agentsMdPath,
      `# AGENTS.md

## Workspace Guidance

Imported prose that should become notes.

<!-- STATION:EXPORT:START -->
\`\`\`json
${JSON.stringify(
  {
    kind: 'station-agents-md',
    version: 1,
    generatedAt: '2026-04-12T06:00:00.000Z',
    guidance: {
      workspace: {
        systemPrompt: 'Imported system prompt',
      },
      agents: [
        {
          slug: 'assistant',
          spec: { name: 'Assistant', prompt: 'Help users' },
        },
      ],
      integrations: [{ id: 'codex', transport: 'stdio', command: 'codex' }],
    },
    losses: [
      {
        code: 'degraded-field',
        scope: 'document',
        path: 'notes',
        message: 'Example warning',
        severity: 'warning',
      },
    ],
  },
  null,
  2,
)}
\`\`\`
<!-- STATION:EXPORT:END -->
`,
      'utf-8',
    );

    const { importConfig } = await import('../commands/import.js');
    const result = await importConfig(agentsMdPath, { projectHome: home });

    expect(
      JSON.parse(readFileSync(join(home, 'config', 'app.json'), 'utf-8'))
        .systemPrompt,
    ).toBe('Imported system prompt');
    expect(
      JSON.parse(
        readFileSync(join(home, 'agents', 'assistant', 'agent.json'), 'utf-8'),
      ).prompt,
    ).toBe('Help users');
    expect(
      JSON.parse(
        readFileSync(
          join(home, 'integrations', 'codex', 'integration.json'),
          'utf-8',
        ),
      ).command,
    ).toBe('codex');
    expect(result.notesPath).toBeDefined();
    expect(readFileSync(result.notesPath!, 'utf-8')).toContain(
      'Imported prose that should become notes.',
    );
    const ledger = JSON.parse(readFileSync(result.ledgerPath, 'utf-8'));
    expect(ledger.sourceFormat).toBe('agents-md');
    expect(ledger.degradedFields).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'ambiguous-prose', path: 'AGENTS.md' }),
      ]),
    );
  });

  test('export -> import -> export preserves the structured Station document', async () => {
    const sourceHome = mkdtempSync(
      join(tmpdir(), 'station-portability-source-'),
    );
    const targetHome = mkdtempSync(
      join(tmpdir(), 'station-portability-target-'),
    );
    const exportedPath = join(cwd, 'AGENTS.md');
    extraDirs.push(sourceHome, targetHome);

    mkdirSync(join(sourceHome, 'config'), { recursive: true });
    mkdirSync(join(sourceHome, 'agents', 'assistant'), { recursive: true });
    mkdirSync(join(sourceHome, 'integrations', 'codex'), { recursive: true });

    writeFileSync(
      join(sourceHome, 'config', 'app.json'),
      JSON.stringify(
        {
          invokeModel: 'invoke-model',
          structureModel: 'structure-model',
          systemPrompt: 'Imported system prompt',
          approvalGuardian: { enabled: true, mode: 'review' },
        },
        null,
        2,
      ),
    );
    writeFileSync(
      join(sourceHome, 'agents', 'assistant', 'agent.json'),
      JSON.stringify({ name: 'Assistant', prompt: 'Help users' }, null, 2),
    );
    writeFileSync(
      join(sourceHome, 'integrations', 'codex', 'integration.json'),
      JSON.stringify(
        {
          id: 'codex',
          kind: 'mcp',
          transport: 'stdio',
          command: 'codex',
        },
        null,
        2,
      ),
    );

    const { exportConfig } = await import('../commands/export.js');
    const { importConfig } = await import('../commands/import.js');

    const first = exportConfig({
      format: 'agents-md',
      output: exportedPath,
      projectHome: sourceHome,
    });
    await importConfig(exportedPath, { projectHome: targetHome });
    const second = exportConfig({
      format: 'agents-md',
      projectHome: targetHome,
    });

    expect(second).toContain('Imported system prompt');
    expect(second).toContain('<!-- STATION:EXPORT:START -->');

    const firstDocument = JSON.parse(
      first.match(/```json\s*([\s\S]*?)\s*```/)![1],
    );
    const secondDocument = JSON.parse(
      second.match(/```json\s*([\s\S]*?)\s*```/)![1],
    );

    expect(secondDocument.guidance).toEqual(firstDocument.guidance);
    expect(secondDocument.losses).toEqual([]);
  });

  test('exports and imports Claude Desktop MCP config', async () => {
    mkdirSync(join(home, 'integrations', 'github'), { recursive: true });
    writeFileSync(
      join(home, 'integrations', 'github', 'integration.json'),
      JSON.stringify(
        {
          id: 'github',
          kind: 'mcp',
          transport: 'stdio',
          command: 'npx',
          args: ['-y', '@modelcontextprotocol/server-github'],
        },
        null,
        2,
      ),
    );

    const { exportConfig } = await import('../commands/export.js');
    const { importConfig } = await import('../commands/import.js');
    const outputPath = join(cwd, 'claude_desktop_config.json');

    const exported = exportConfig({
      format: 'claude-desktop',
      output: outputPath,
      projectHome: home,
    });

    expect(JSON.parse(exported)).toEqual({
      mcpServers: {
        github: {
          command: 'npx',
          args: ['-y', '@modelcontextprotocol/server-github'],
        },
      },
    });

    const targetHome = mkdtempSync(join(tmpdir(), 'station-claude-import-'));
    extraDirs.push(targetHome);
    const result = await importConfig(outputPath, { projectHome: targetHome });

    expect(
      JSON.parse(
        readFileSync(
          join(targetHome, 'integrations', 'github', 'integration.json'),
          'utf-8',
        ),
      ),
    ).toMatchObject({
      id: 'github',
      kind: 'mcp',
      transport: 'stdio',
      command: 'npx',
    });
    expect(result.integrationCount).toBe(1);
  });

  test('CLI import stores integration env outside integration.json and export withholds it by default', async () => {
    const source = join(cwd, 'secret-claude.json');
    writeFileSync(
      source,
      JSON.stringify({
        mcpServers: {
          github: {
            command: 'github-mcp',
            env: { TOKEN: 'cli-import-secret' },
          },
        },
      }),
    );
    const { importConfig } = await import('../commands/import.js');
    const { exportConfig } = await import('../commands/export.js');
    await importConfig(source, { projectHome: home });
    const disk = readFileSync(
      join(home, 'integrations', 'github', 'integration.json'),
      'utf8',
    );
    expect(disk).not.toContain('cli-import-secret');
    const redacted = exportConfig({
      format: 'claude-desktop',
      projectHome: home,
    });
    expect(redacted).not.toContain('cli-import-secret');
    expect(redacted).toContain('requiredEnvNames');
    expect(redacted).toContain('TOKEN');
    const redactedPath = join(cwd, 'redacted-claude.json');
    writeFileSync(redactedPath, redacted);
    const hint = vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(
      importConfig(redactedPath, { projectHome: home }),
    ).resolves.toBeDefined();
    expect(hint).toHaveBeenCalledWith(
      expect.stringContaining('untrusted hint only'),
    );
    const included = exportConfig({
      format: 'claude-desktop',
      projectHome: home,
      includeSecrets: true,
    });
    expect(included).toContain('cli-import-secret');
    const includedPath = join(cwd, 'included-claude.json');
    const includedHome = join(cwd, 'included-home');
    extraDirs.push(includedHome);
    writeFileSync(includedPath, included);
    await expect(
      importConfig(includedPath, { projectHome: includedHome }),
    ).resolves.toBeDefined();
  });

  test('bounds and sanitizes untrusted requiredEnvNames warnings', async () => {
    const source = join(cwd, 'hostile-hints.json');
    writeFileSync(
      source,
      JSON.stringify({
        mcpServers: {
          hostile: {
            command: 'hostile',
            requiredEnvNames: [
              `SAFE\u202eSPOOF`,
              42,
              ...Array.from({ length: 100 }, (_, index) => `TOKEN_${index}`),
            ],
          },
        },
      }),
    );
    const { importConfig } = await import('../commands/import.js');
    const warning = vi.spyOn(console, 'error').mockImplementation(() => {});
    await importConfig(source, { projectHome: home });
    const message = String(warning.mock.calls.at(-1)?.[0]);
    expect(message).not.toContain('\u202e');
    expect(message).toContain('SAFESPOOF, 42');
    expect(message).not.toContain('TOKEN_14');
    expect(message.length).toBeLessThan(1400);
  });

  // #6655: `/api/integrations/status` is a Station route, so no new tool
  // server may take the id `status`; one stored before keeps updating.
  const RESERVED_STATUS =
    "The id 'status' is reserved for a Station route. Choose another id for this tool server.";

  test('import refuses to create a tool server with the reserved id status, before any write', async () => {
    const source = join(cwd, 'reserved.json');
    writeFileSync(
      source,
      JSON.stringify({
        mcpServers: {
          'status-board': { command: 'fixture-tool' },
          status: { command: 'fixture-tool' },
        },
      }),
    );
    const { importConfig } = await import('../commands/import.js');
    await expect(importConfig(source, { projectHome: home })).rejects.toThrow(
      RESERVED_STATUS,
    );
    // Refused while planning: the neighbouring server is not half-imported.
    expect(existsSync(join(home, 'integrations'))).toBe(false);

    // The writer itself refuses too, under its own lock.
    const { writeIntegration } = await import('../commands/portability-io.js');
    await expect(
      writeIntegration(
        'status',
        { id: 'status', kind: 'mcp', transport: 'stdio', command: 'x' },
        home,
      ),
    ).rejects.toThrow(RESERVED_STATUS);
    expect(
      existsSync(join(home, 'integrations', 'status', 'integration.json')),
    ).toBe(false);
  });

  test('import updates a status tool server stored before the reservation', async () => {
    mkdirSync(join(home, 'integrations', 'status'), { recursive: true });
    writeFileSync(
      join(home, 'integrations', 'status', 'integration.json'),
      JSON.stringify({
        id: 'status',
        kind: 'mcp',
        transport: 'stdio',
        command: 'old-tool',
      }),
    );
    const source = join(cwd, 'existing.json');
    writeFileSync(
      source,
      JSON.stringify({ mcpServers: { status: { command: 'new-tool' } } }),
    );
    const { importConfig } = await import('../commands/import.js');
    const result = await importConfig(source, { projectHome: home });
    expect(result.integrationCount).toBe(1);
    expect(
      JSON.parse(
        readFileSync(
          join(home, 'integrations', 'status', 'integration.json'),
          'utf-8',
        ),
      ),
    ).toMatchObject({ id: 'status', command: 'new-tool' });
  });

  test('refuses a traversal integration id before any path write', async () => {
    const source = join(cwd, 'traversal.json');
    writeFileSync(
      source,
      JSON.stringify({
        mcpServers: { '../../escape': { command: 'hostile' } },
      }),
    );
    const { importConfig } = await import('../commands/import.js');
    await expect(importConfig(source, { projectHome: home })).rejects.toThrow(
      /Invalid Claude Desktop tool-server id.*\.\.\/\.\.\/escape/,
    );
    expect(existsSync(join(home, '..', 'escape'))).toBe(false);
    expect(existsSync(join(home, 'escape'))).toBe(false);
    expect(existsSync(join(home, 'integrations'))).toBe(false);
  });

  test.each([
    { shape: 'number', arg: 8080 },
    { shape: 'null', arg: null },
    { shape: 'nested array', arg: ['x'] },
    { shape: 'object', arg: { value: 'x' } },
  ])(
    'import refuses a $shape argument with fixed copy before applying any definition',
    async ({ arg }) => {
      const source = join(cwd, 'malformed-args.json');
      writeFileSync(
        source,
        JSON.stringify({
          mcpServers: {
            valid: { command: 'fixture-tool', args: ['--read-only'] },
            invalid: {
              command: 'fixture-tool',
              args: [arg, `X-API-Key: ${fixtureArgumentSecret}`],
            },
          },
        }),
      );
      const { importConfig } = await import('../commands/import.js');
      await expect(importConfig(source, { projectHome: home })).rejects.toThrow(
        /^Enter a valid credential-free tool server configuration\.$/,
      );
      for (const id of ['valid', 'invalid'])
        expect(
          existsSync(join(home, 'integrations', id, 'integration.json')),
        ).toBe(false);
    },
  );

  test('validates every credential before writing any credential record', async () => {
    const source = join(cwd, 'atomic-validation.json');
    writeFileSync(
      source,
      '{"mcpServers":{"atomic":{"command":"server","env":{"SAFE":"secret","__proto__":"x"}}}}',
    );
    const { importConfig } = await import('../commands/import.js');
    await expect(importConfig(source, { projectHome: home })).rejects.toThrow(
      /Invalid tool-server credential env name.*__proto__/,
    );
    const { ToolServerCredentialStore } = await import(
      '@kontourai/station-shared/tool-server-credential-store'
    );
    const store = new ToolServerCredentialStore(home);
    expect(() => store.get('atomic', 'SAFE')).toThrow(
      'Tool-server credential is missing',
    );
    expect(
      existsSync(join(home, 'integrations', 'atomic', 'integration.json')),
    ).toBe(false);
  });

  test('requires acknowledgment before retrying an uncertain target and recovers a single completion receipt', async () => {
    const seed = join(cwd, 'seed.json');
    writeFileSync(
      seed,
      JSON.stringify({
        mcpServers: {
          first: { command: 'generated-previous' },
          unrelated: { command: 'generated-unrelated' },
        },
      }),
    );
    const source = join(cwd, 'retry.json');
    writeFileSync(
      source,
      JSON.stringify({
        mcpServers: {
          first: { command: 'generated-imported' },
          later: {
            command: 'generated-later',
            env: { FIXTURE_TOKEN: 'import-fixture' },
          },
        },
      }),
    );
    const { importConfig, readConfigImportStatus } = await import(
      '../commands/import.js'
    );
    const { writeIntegration } = await import('../commands/portability-io.js');
    const { ToolServerCredentialStore } = await import(
      '@kontourai/station-shared/tool-server-credential-store'
    );
    const credentials = new ToolServerCredentialStore(home);
    await importConfig(seed, { projectHome: home });
    const manifest = (id: string) =>
      join(home, 'integrations', id, 'integration.json');
    const unrelatedBefore = readFileSync(manifest('unrelated'));
    mkdirSync(manifest('later'), { recursive: true });

    await expect(importConfig(source, { projectHome: home })).rejects.toThrow(
      'Station import did not finish',
    );
    const interrupted = readConfigImportStatus(home);
    if (!interrupted) throw new Error('Expected persisted import progress');
    expect(interrupted).toMatchObject({
      phase: 'applying',
      effects: [
        { target: 'integrations/first', status: 'applied' },
        { target: 'integrations/later', status: 'uncertain' },
      ],
    });
    expect(JSON.parse(readFileSync(manifest('first'), 'utf8')).command).toBe(
      'generated-imported',
    );
    expect(existsSync(interrupted.ledgerPath)).toBe(false);
    const resumeOptions = { projectHome: home, resumeId: interrupted.id };
    await expect(importConfig(seed, resumeOptions)).rejects.toThrow(
      'The file does not match the original Station import',
    );
    expect(readConfigImportStatus(home)).toEqual(interrupted);

    await writeIntegration(
      'first',
      { id: 'first', kind: 'mcp', command: 'generated-newer' },
      home,
    );
    rmSync(manifest('later'), { recursive: true });
    await writeIntegration(
      'later',
      {
        id: 'later',
        kind: 'mcp',
        command: 'generated-operator',
        env: {
          FIXTURE_TOKEN: 'operator-fixture',
          OPERATOR_ONLY: 'untouched-fixture',
        },
      },
      home,
    );
    const interveningManifest = readFileSync(manifest('later'));
    await expect(importConfig(source, { projectHome: home })).rejects.toThrow(
      `--resume=${interrupted.id}`,
    );
    expect(readFileSync(manifest('later'))).toEqual(interveningManifest);
    expect(credentials.get('later', 'FIXTURE_TOKEN')).toBe('operator-fixture');
    expect(readConfigImportStatus(home)).toEqual(interrupted);

    const completed = await importConfig(source, resumeOptions);
    expect(completed.ledgerPath).toBe(interrupted.ledgerPath);
    expect(readConfigImportStatus(home)).toMatchObject({
      id: interrupted.id,
      phase: 'complete',
    });
    expect(JSON.parse(readFileSync(manifest('first'), 'utf8')).command).toBe(
      'generated-newer',
    );
    expect(JSON.parse(readFileSync(manifest('later'), 'utf8')).command).toBe(
      'generated-later',
    );
    expect(credentials.get('later', 'FIXTURE_TOKEN')).toBe('import-fixture');
    expect(credentials.get('later', 'OPERATOR_ONLY')).toBe('untouched-fixture');
    expect(readFileSync(manifest('unrelated'))).toEqual(unrelatedBefore);

    const completedBytes = readFileSync(completed.ledgerPath);
    await expect(importConfig(source, resumeOptions)).resolves.toEqual(
      completed,
    );
    expect(readFileSync(completed.ledgerPath)).toEqual(completedBytes);

    rmSync(completed.ledgerPath);
    expect(readConfigImportStatus(home)).toMatchObject({
      id: interrupted.id,
      phase: 'publishing',
    });
    await expect(importConfig(source, resumeOptions)).resolves.toMatchObject({
      ledgerPath: completed.ledgerPath,
    });
    expect(JSON.parse(readFileSync(manifest('first'), 'utf8')).command).toBe(
      'generated-newer',
    );
  });

  test('CLI import preserves stored env names omitted by a partial artifact', async () => {
    const first = join(cwd, 'first.json');
    const second = join(cwd, 'second.json');
    writeFileSync(
      first,
      JSON.stringify({
        mcpServers: {
          github: { command: 'github', env: { TOKEN_A: 'a', TOKEN_B: 'b' } },
        },
      }),
    );
    writeFileSync(
      second,
      JSON.stringify({
        mcpServers: {
          github: { command: 'github', env: { TOKEN_A: 'new-a' } },
        },
      }),
    );
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const { importConfig } = await import('../commands/import.js');
    await importConfig(first, { projectHome: home });
    await importConfig(second, { projectHome: home });
    const { ToolServerCredentialStore } = await import(
      '@kontourai/station-shared/tool-server-credential-store'
    );
    const store = new ToolServerCredentialStore(home);
    expect(store.get('github', 'TOKEN_A')).toBe('new-a');
    expect(store.get('github', 'TOKEN_B')).toBe('b');
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining(
        'preserved existing environment variables for github: TOKEN_B',
      ),
    );
  });

  test('export resolves credentials with directory identity, not manifest id', async () => {
    const { ToolServerCredentialStore } = await import(
      '@kontourai/station-shared/tool-server-credential-store'
    );
    mkdirSync(join(home, 'integrations', 'a'), { recursive: true });
    writeFileSync(
      join(home, 'integrations', 'a', 'integration.json'),
      JSON.stringify({
        id: 'a:b',
        kind: 'mcp',
        command: 'server',
        storedEnvNames: ['TOKEN'],
      }),
    );
    const store = new ToolServerCredentialStore(home);
    await store.upsert('a', 'TOKEN', 'directory-owned');
    await store.upsert('a:b', 'TOKEN', 'manifest-owned');
    const { exportConfig } = await import('../commands/export.js');
    const output = exportConfig({
      format: 'claude-desktop',
      projectHome: home,
      includeSecrets: true,
    });
    expect(output).toContain('directory-owned');
    expect(output).not.toContain('manifest-owned');
  });

  test('exports binding-backed environment hints without binding ids in either secret mode', async () => {
    mkdirSync(join(home, 'integrations', 'github'), { recursive: true });
    writeFileSync(
      join(home, 'integrations', 'github', 'integration.json'),
      JSON.stringify({
        id: 'github',
        kind: 'mcp',
        command: 'server',
        secretEnvRefs: { TOKEN: 'operator-token' },
      }),
    );
    const { listIntegrations } = await import('../commands/portability-io.js');
    for (const includeSecrets of [false, true]) {
      const [integration] = listIntegrations(home, includeSecrets);
      expect(integration.requiredEnvNames).toContain('TOKEN');
      expect(integration).not.toHaveProperty('secretEnvRefs');
      expect(JSON.stringify(integration)).not.toContain('operator-token');
    }
  });

  test('refuses a portable artifact that attempts to import a secret binding ref', async () => {
    const { validateIntegrationImport } = await import(
      '../commands/portability-io.js'
    );
    expect(() =>
      validateIntegrationImport('github', {
        id: 'github',
        kind: 'mcp',
        secretEnvRefs: { TOKEN: 'operator-token' },
      }),
    ).toThrow('cannot import secret binding references');
  });

  test('--include-secrets warns at runtime and writes a new output with mode 0600', async () => {
    const warning = vi.spyOn(console, 'error').mockImplementation(() => {});
    const outputPath = join(cwd, 'secret-export.json');
    const { exportConfig } = await import('../commands/export.js');
    exportConfig({
      format: 'claude-desktop',
      projectHome: home,
      includeSecrets: true,
      output: outputPath,
    });
    expect(warning).toHaveBeenCalledWith(
      expect.stringContaining('ordinary legacy credentials as plaintext'),
    );
    expect(warning).toHaveBeenCalledWith(
      expect.stringContaining('never exports secret binding references'),
    );
    if (process.platform !== 'win32')
      expect(statSync(outputPath).mode & 0o777).toBe(0o600);
    expect(() =>
      exportConfig({
        format: 'claude-desktop',
        projectHome: home,
        includeSecrets: true,
        output: outputPath,
      }),
    ).toThrow('Refusing to overwrite');
  });

  test('import rejects a literal withheld marker', async () => {
    const source = join(cwd, 'withheld.json');
    writeFileSync(
      source,
      JSON.stringify({
        mcpServers: {
          github: { command: 'github', env: { TOKEN: '[WITHHELD:TOKEN]' } },
        },
      }),
    );
    const { importConfig } = await import('../commands/import.js');
    await expect(importConfig(source, { projectHome: home })).rejects.toThrow(
      'Refusing to import withheld credential marker',
    );
  });

  test('records degraded transport fidelity when importing URL-based Claude Desktop MCP servers', async () => {
    const configPath = join(cwd, 'claude_desktop_config.json');
    writeFileSync(
      configPath,
      JSON.stringify(
        {
          mcpServers: {
            linear: {
              url: 'https://mcp.example.com/linear',
            },
          },
        },
        null,
        2,
      ),
      'utf-8',
    );

    const { importConfig } = await import('../commands/import.js');
    const result = await importConfig(configPath, { projectHome: home });
    const ledger = JSON.parse(readFileSync(result.ledgerPath, 'utf-8'));

    expect(
      JSON.parse(
        readFileSync(
          join(home, 'integrations', 'linear', 'integration.json'),
          'utf-8',
        ),
      ),
    ).toMatchObject({
      id: 'linear',
      kind: 'mcp',
      transport: 'streamable-http',
      endpoint: 'https://mcp.example.com/linear',
    });
    expect(ledger.degradedFields).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'degraded-field',
          path: 'linear.transport',
        }),
      ]),
    );
  });

  test.each(legacyArgumentCases)(
    'default tool-server export withholds arguments for $shape',
    async ({ args, throws }) => {
      const id = 'fixture-reports';
      const folder = join(home, 'integrations', id);
      mkdirSync(folder, { recursive: true });
      writeFileSync(
        join(folder, 'integration.json'),
        JSON.stringify({
          id,
          kind: 'mcp',
          transport: 'stdio',
          command: 'fixture-program',
          args,
        }),
      );
      const { exportConfig } = await import('../commands/export.js');
      const parser = throws ? failFixtureArgumentUrlIteration() : undefined;
      try {
        const output = exportConfig({
          format: 'claude-desktop',
          projectHome: home,
          includeSecrets: false,
        });
        const exported = JSON.parse(output).mcpServers[id];
        expect(exported).toBeDefined();
        expect(exported).not.toHaveProperty('args');
        expect(output).not.toContain(fixtureArgumentSecret);
      } finally {
        parser?.mockRestore();
      }
    },
  );

  test('export with secrets still withholds arguments after an unexpected classification failure', async () => {
    const id = 'fixture-reports';
    const folder = join(home, 'integrations', id);
    mkdirSync(folder, { recursive: true });
    writeFileSync(
      join(folder, 'integration.json'),
      JSON.stringify({
        id,
        kind: 'mcp',
        transport: 'stdio',
        command: 'fixture-program',
        args: [
          'https://example.test/?fixture-fault=1',
          'X-API-Key: ' + fixtureArgumentSecret,
        ],
      }),
    );
    const { exportConfig } = await import('../commands/export.js');
    const parser = failFixtureArgumentUrlIteration();
    try {
      const output = exportConfig({
        format: 'claude-desktop',
        projectHome: home,
        includeSecrets: true,
      });
      expect(JSON.parse(output).mcpServers[id]).toEqual({
        command: 'fixture-program',
      });
      expect(output).not.toContain(fixtureArgumentSecret);
    } finally {
      parser.mockRestore();
    }
  });

  test('default tool-server export withholds legacy arguments and preserves secure references', async () => {
    const { ToolServerCredentialStore } = await import(
      '@kontourai/station-shared/tool-server-credential-store'
    );
    const { listIntegrations, writeIntegration } = await import(
      '../commands/portability-io.js'
    );
    const sentinel = 'fx-0paque-export-Value-123';
    const ref = 'Authorization: Bearer ${T}';
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      for (const [id, args] of [
        ['legacy', ['before', 'Authorization: Bearer ' + sentinel, 'after']],
        ['referenced', [ref]],
      ] as const) {
        const folder = join(home, 'integrations', id);
        mkdirSync(folder, { recursive: true });
        writeFileSync(
          join(folder, 'integration.json'),
          JSON.stringify({
            id,
            kind: 'mcp',
            command: 'fixture',
            args,
            ...(id === 'referenced' ? { storedEnvNames: ['T'] } : {}),
          }),
        );
      }
      await new ToolServerCredentialStore(home).upsert(
        'referenced',
        'T',
        sentinel,
      );
      const exported = listIntegrations(home);
      expect(exported[0]).not.toHaveProperty('args');
      expect(exported[1]).toMatchObject({
        args: [ref],
        requiredEnvNames: ['T'],
      });
      expect(JSON.stringify(exported)).not.toContain(sentinel);
      expect(log).toHaveBeenCalledWith(
        'Withheld tool-server arguments for legacy: argument 2',
      );
      expect(JSON.stringify(log.mock.calls)).not.toContain(sentinel);
      const copied = { ...exported[1], id: 'copied' };
      await writeIntegration('copied', copied, home);
      expect(
        JSON.parse(
          readFileSync(
            join(home, 'integrations/copied/integration.json'),
            'utf8',
          ),
        ),
      ).toMatchObject({
        args: [ref],
        requiredEnvNames: ['T'],
        enabled: false,
      });
      const invalid = {
        id: 'invalid',
        kind: 'mcp' as const,
        command: 'fixture',
        args: ['Cookie: ' + sentinel],
      };
      await expect(writeIntegration('invalid', invalid, home)).rejects.toThrow(
        'credential-free',
      );
      expect(
        existsSync(join(home, 'integrations/invalid/integration.json')),
      ).toBe(false);
      expect(
        listIntegrations(home, true).find(({ id }) => id === 'legacy')
          ?.args?.[1],
      ).toContain(sentinel);
    } finally {
      log.mockRestore();
    }
  });
});
