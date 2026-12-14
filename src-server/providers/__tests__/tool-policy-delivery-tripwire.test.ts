import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  ENGINE_CAPABILITY_MATRICES,
  externalToolPolicyAdapters,
  STATION_PRE_TOOL_POLICY_SEAMS,
  UNKNOWN_EXTERNAL_ENGINE_MATRIX,
} from '@kontourai/station-contracts/engine-capability-matrix';
import {
  adapterToolRuleSupport,
  RESERVED_BUILTIN_SERVER_IDS,
} from '@kontourai/station-contracts/tool-rule-support';
import ts from 'typescript-api';
import { describe, expect, test, vi } from 'vitest';
import { ConfigLoader } from '../../domain/config-loader.js';
import { createAgentHooks } from '../../runtime/agents/agent-hooks.js';
import {
  builtinStationControlServerPath,
  builtinStationKnowledgeServerPath,
} from '../../runtime/bootstrap/station-control-runtime-env.js';
import { createElicitationCallback } from '../../runtime/conversation/stream-orchestrator.js';
import { InjectableStream } from '../../runtime/streaming/InjectableStream.js';
import {
  type MCPToolNameMappingEntry,
  normalizeLoadedMCPTools,
} from '../../runtime/tools/mcp-tool-names.js';
import { isAutoApprovedExternalTool } from '../../runtime/tools/tool-approval.js';
import { ApprovalRegistry } from '../../services/approvals/approval-registry.js';
import { MCPToolProvenanceGeneration } from '../../services/orchestration/mcp-tool-provenance.js';

const adapterSource = (module: string) =>
  readFileSync(
    resolve(process.cwd(), `src-server/providers/adapters/${module}.ts`),
    'utf8',
  );

function unwrappedCallTarget(expression: ts.Expression): ts.Expression {
  let current = expression;
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isNonNullExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isTypeAssertionExpression(current)
  ) {
    current = current.expression;
  }
  return current;
}

function parse(source: string): ts.SourceFile {
  return ts.createSourceFile(
    'adapter.ts',
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
}

/**
 * The three syntactic forms in which an adapter can actually WIRE a name,
 * kept apart so each expectation can demand the one that carries its meaning.
 *
 * - `propertyNames`: the name of an object-literal property (or a method), i.e.
 *   `canUseTool: ...` and `PreToolUse: [...]`. This is where an SDK option or
 *   hook is attached. A string-literal property KEY counts; a string-literal
 *   property VALUE does not.
 * - `calledNames`: the unwrapped callee identifier of a call, i.e.
 *   `isAutoApprovedExternalTool(...)` -- reusing `unwrappedCallTarget` so an
 *   optional-chain or non-null call form still counts.
 * - `assignmentTargets`: the left side of an `=`, i.e.
 *   `client.requestPermission = ...`, which is how ACP overrides its handler.
 *   Deliberately NOT variable declarations: `const canUseTool = 1;` is a dead
 *   local, not a wiring.
 *
 * What is excluded is the point. Comments are trivia and produce no nodes, so
 * `claude-adapter.ts`'s seven `canUseTool` and two `PreToolUse` mentions in
 * prose cannot satisfy anything -- that was the raw-`toContain` defect this
 * replaced. Bare identifiers and string-literal VALUES are excluded too,
 * because they were the second defect: an unused
 * `import { isAutoApprovedExternalTool }` survives deleting the only call, and
 * `hookEventName: 'PreToolUse' as const` (the hook's own OUTPUT envelope,
 * :756/:766) survives deleting the entire `hooks: { PreToolUse: [...] }`
 * spread that is the only attachment of that hook to the SDK options.
 */
interface AdapterWiring {
  propertyNames: Set<string>;
  calledNames: Set<string>;
  assignmentTargets: Set<string>;
  approvalNameClaims: Set<string>;
}

function adapterWiring(source: string): AdapterWiring {
  const propertyNames = new Set<string>();
  const calledNames = new Set<string>();
  const assignmentTargets = new Set<string>();
  const approvalNameClaims = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (
      ts.isPropertyAssignment(node) ||
      ts.isShorthandPropertyAssignment(node) ||
      ts.isMethodDeclaration(node)
    ) {
      const name = node.name;
      if (name && (ts.isIdentifier(name) || ts.isStringLiteral(name))) {
        propertyNames.add(name.text);
      }
    }
    if (ts.isCallExpression(node)) {
      const target = unwrappedCallTarget(node.expression);
      const called = ts.isIdentifier(target)
        ? target.text
        : ts.isPropertyAccessExpression(target)
          ? target.name.text
          : undefined;
      if (called) calledNames.add(called);
      if (called === 'isAutoApprovedExternalTool') {
        const provenance = node.arguments[3];
        approvalNameClaims.add(
          !provenance
            ? 'self-reported'
            : ts.isStringLiteral(provenance)
              ? provenance.text
              : 'unresolved',
        );
      }
    }
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken
    ) {
      const left = node.left;
      if (ts.isIdentifier(left)) assignmentTargets.add(left.text);
      else if (ts.isPropertyAccessExpression(left)) {
        assignmentTargets.add(left.name.text);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(parse(source));
  return { propertyNames, calledNames, assignmentTargets, approvalNameClaims };
}

function runtimeApprovalNameClaims(): Map<string, string[]> {
  const claims = new Map<string, string[]>();
  const runtime = readFileSync(
    resolve(process.cwd(), 'src-server/runtime/bootstrap/station-runtime.ts'),
    'utf8',
  );
  const visit = (node: ts.Node): void => {
    if (
      ts.isPropertyAssignment(node) &&
      ts.isIdentifier(node.name) &&
      ts.isArrowFunction(node.initializer)
    ) {
      const body = node.initializer.body;
      if (
        ts.isCallExpression(body) &&
        ts.isPropertyAccessExpression(body.expression) &&
        body.expression.name.text === 'resolveExternalPreToolPolicy'
      ) {
        const key = node.name.text;
        const provenance = body.arguments[1];
        claims.set(key, [
          ...(claims.get(key) ?? []),
          provenance && ts.isStringLiteral(provenance)
            ? provenance.text
            : 'unresolved',
        ]);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(parse(runtime));
  return claims;
}

async function stationApproves(
  pattern: string,
  externalName: string,
  mcp?: { server: string; tool: string },
  withRule = true,
): Promise<boolean> {
  const mapping = new Map<string, MCPToolNameMappingEntry>();
  let toolName = externalName;
  if (mcp) {
    const [loaded] = normalizeLoadedMCPTools(
      'planner',
      [{ name: `${mcp.server}_${mcp.tool}` }],
      mapping,
      new Map(),
      new MCPToolProvenanceGeneration(),
      mcp.server,
      () => ({ serverId: mcp.server, originalToolName: mcp.tool }),
      { debug: () => {} },
      mcp.server === 'station-control',
    );
    if (!loaded) throw new Error('Tool did not load');
    toolName = loaded.name;
  }
  const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn() };
  const spec = {
    name: 'Planner',
    prompt: '',
    tools: {
      mcpServers: mcp ? [mcp.server] : [],
      autoApprove: withRule ? [pattern] : [],
    },
  };
  const hooks = createAgentHooks({
    spec,
    appConfig: { defaultModel: '', invokeModel: '', structureModel: '' },
    configLoader: new ConfigLoader({ projectHomeDir: process.cwd() }),
    agentFixedTokens: new Map(),
    memoryAdapters: new Map(),
    toolNameMapping: mapping,
    logger,
  });
  if (mcp && RESERVED_BUILTIN_SERVER_IDS.includes(mcp.server)) {
    // Chat checks the original built-in name when the pre-tool hook asks.
    const registry = new ApprovalRegistry(logger);
    vi.spyOn(registry, 'register').mockResolvedValue(false);
    const elicitation = createElicitationCallback(
      spec,
      mapping,
      registry,
      new InjectableStream(),
      logger,
      () => 'conversation',
    );
    hooks.registerApprovalRequester(
      'conversation',
      async (tool, guardianReason) =>
        (await elicitation(
          { ...tool, type: 'tool-approval' },
          guardianReason,
        )) === true,
    );
  } else {
    hooks.registerApprovalRequester('conversation', async () => false);
  }
  if (!hooks.beforeToolCall) throw new Error('Missing Station pre-tool hook');
  return (
    (await hooks.beforeToolCall(
      { toolName, toolCallId: 'tool-1', toolArgs: {} },
      { agentSlug: 'planner', conversationId: 'conversation' },
    )) === true
  );
}

/**
 * A hook name wired in ANY of the three forms. The matrix declares the hook's
 * NAME, not the syntax that attaches it, and the two declared adapters attach
 * their permission hook differently -- Claude as an SDK option property
 * (`canUseTool:`), ACP by overriding the client handler
 * (`client.requestPermission =`). So this accepts property-name, call, or
 * assignment-target, and nothing weaker. If the matrix ever declares the form,
 * demand that one instead of this union.
 */
function isWiredAnyForm(wiring: AdapterWiring, name: string): boolean {
  return (
    wiring.propertyNames.has(name) ||
    wiring.calledNames.has(name) ||
    wiring.assignmentTargets.has(name)
  );
}

/**
 * Finds real calls to a Station-owned pre-tool seam, including optional-chain
 * and non-null invocation syntax. Parsing avoids a source-text regex silently
 * missing another valid TypeScript call form.
 */
function managedPreToolSeamCalls(source: string): string[] {
  const sourceFile = parse(source);
  const calls = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const target = unwrappedCallTarget(node.expression);
      const name = ts.isIdentifier(target)
        ? target.text
        : ts.isPropertyAccessExpression(target)
          ? target.name.text
          : undefined;
      if (
        name &&
        (STATION_PRE_TOOL_POLICY_SEAMS as readonly string[]).includes(name)
      ) {
        calls.add(name);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return [...calls];
}

describe('tool-policy delivery declaration tripwire (station#2245)', () => {
  test('declares the actual pre-tool delivery boundary, fail-closed for unknown engines', () => {
    expect(ENGINE_CAPABILITY_MATRICES.station.toolPolicy).toMatchObject({
      state: 'native',
      evidence: 'beforeToolCall',
    });
    expect(ENGINE_CAPABILITY_MATRICES.claude.toolPolicy).toMatchObject({
      state: 'partial',
      permissionHook: 'canUseTool',
      preToolHook: 'PreToolUse',
      evidence: 'sharedStagedPolicy',
    });
    expect(ENGINE_CAPABILITY_MATRICES.acp.toolPolicy).toMatchObject({
      state: 'partial',
      permissionHook: 'requestPermission',
      evidence: 'sharedStagedPolicy',
      toolIdentity: 'self-reported',
    });
    expect(ENGINE_CAPABILITY_MATRICES.codex.toolPolicy).toMatchObject({
      state: 'unsupported',
      adapterModule: 'codex-adapter',
    });
    expect(UNKNOWN_EXTERNAL_ENGINE_MATRIX.toolPolicy.state).toBe('unsupported');
  });

  const reservedTools: Record<string, string> = {
    'station-control': 'list_agents',
    'station-knowledge': 'search_knowledge',
    'station-browser': 'browser_click',
  };
  const sharedCallbacks = new Map([
    ['claude-adapter', 'resolvePreToolPolicy'],
    ['acp-adapter', 'resolveAcpPreToolPolicy'],
  ]);
  const cases: {
    pattern: string;
    externalName: string;
    mcp?: { server: string; tool: string };
  }[] = [
    { pattern: 'Read', externalName: 'Read' },
    { pattern: 'Read*', externalName: 'ReadFile' },
    {
      pattern: 'mcp/github/read',
      externalName: 'mcp__github__read',
      mcp: { server: 'github', tool: 'read' },
    },
    ...RESERVED_BUILTIN_SERVER_IDS.map((server) => {
      const tool = reservedTools[server];
      if (!tool) throw new Error(`Missing reserved tool fixture for ${server}`);
      return {
        pattern: `${server}_*`,
        externalName: `mcp__${server}__${tool}`,
        mcp: { server, tool },
      };
    }),
  ];

  test.each(cases)(
    'matches declared adapter coverage for $pattern against the approval matcher',
    async ({ pattern, externalName, mcp }) => {
      const servers = [
        {
          id: 'station-control',
          command: 'node',
          args: [builtinStationControlServerPath()],
        },
        {
          id: 'station-knowledge',
          command: 'node',
          args: [builtinStationKnowledgeServerPath()],
        },
      ];
      const sharedClaims = runtimeApprovalNameClaims();
      for (const [engine, { toolPolicy }] of Object.entries(
        ENGINE_CAPABILITY_MATRICES,
      )) {
        const supported =
          adapterToolRuleSupport(engine, pattern) !== 'unsupported';
        if (toolPolicy.state === 'native') {
          expect(
            await stationApproves(pattern, externalName, mcp, false),
            'Station without the rule',
          ).toBe(false);
          expect(
            await stationApproves(pattern, externalName, mcp),
            engine,
          ).toBe(supported);
        } else if (toolPolicy.state === 'partial') {
          const { approvalNameClaims } = adapterWiring(
            adapterSource(toolPolicy.adapterModule),
          );
          const sharedCallback = sharedCallbacks.get(toolPolicy.adapterModule);
          const local = [...approvalNameClaims];
          const shared = sharedCallback
            ? sharedClaims.get(sharedCallback)
            : undefined;
          expect(local, `${engine} adapter path`).toHaveLength(1);
          expect(shared, `${engine} shared policy path`).toHaveLength(1);
          for (const [path, provenance] of [
            ['adapter', local[0]],
            ['shared policy', shared?.[0]],
          ]) {
            if (provenance !== 'authentic' && provenance !== 'self-reported')
              throw new Error(`Unresolved ${engine} ${path} name provenance`);
            expect(
              isAutoApprovedExternalTool(
                externalName,
                [pattern],
                servers,
                provenance,
              ),
              `${engine} ${path}`,
            ).toBe(supported);
          }
        } else {
          expect(supported, engine).toBe(false);
        }
      }
    },
  );

  test.each([
    ['beforeToolCall direct', 'beforeToolCall();', 'beforeToolCall'],
    ['beforeToolCall optional', 'beforeToolCall?.();', 'beforeToolCall'],
    ['beforeToolCall non-null', 'beforeToolCall!();', 'beforeToolCall'],
    ['checkToolCall direct', 'hooks.checkToolCall();', 'checkToolCall'],
    ['checkToolCall optional', 'hooks.checkToolCall?.();', 'checkToolCall'],
    ['checkToolCall non-null', 'hooks.checkToolCall!();', 'checkToolCall'],
  ])(
    'detects the managed pre-tool seam for %s',
    (_description, source, expectedSeam) => {
      expect(managedPreToolSeamCalls(source)).toEqual([expectedSeam]);
    },
  );

  test('derives every declared external adapter tripwire from the matrix declaration', () => {
    const adapters = externalToolPolicyAdapters();
    expect(adapters.length).toBeGreaterThan(0);

    for (const { delivery } of adapters) {
      const source = adapterSource(delivery.adapterModule);
      expect(managedPreToolSeamCalls(source)).toEqual([]);
      if (delivery.state === 'unsupported' && delivery.boundToolPreview) {
        const { hook } = delivery.boundToolPreview;
        expect(adapterWiring(source).calledNames.has(hook), hook).toBe(true);
      }
      if (delivery.state === 'partial') {
        const wiring = adapterWiring(source);
        expect(
          isWiredAnyForm(wiring, delivery.permissionHook),
          `${delivery.adapterModule}.ts must WIRE the declared permission hook ` +
            `'${delivery.permissionHook}' -- as an object-literal property name, ` +
            'a call, or the left side of an assignment. A mention in a comment, ' +
            'a bare identifier such as an unused import, a dead ' +
            `\`const ${delivery.permissionHook} = ...\`, or a string-literal ` +
            'VALUE does not deliver a tool policy.',
        ).toBe(true);
        expect(
          wiring.calledNames.has('isAutoApprovedExternalTool'),
          `${delivery.adapterModule}.ts must CALL isAutoApprovedExternalTool. ` +
            'Importing it is not calling it: the import outlives the call site, ' +
            'so a guard replaced by `if (false)` leaves external auto-approve ' +
            'parity silently undelivered.',
        ).toBe(true);
        if (delivery.preToolHook) {
          expect(
            wiring.propertyNames.has(delivery.preToolHook),
            `${delivery.adapterModule}.ts must ATTACH the declared pre-tool hook ` +
              `'${delivery.preToolHook}' as an object-literal property name -- ` +
              'that property is how the hook reaches the engine SDK options. The same ' +
              "string appearing as a property VALUE (the hook's own output " +
              'envelope) is emitted by the callback and survives deleting the ' +
              'wiring entirely.',
          ).toBe(true);
        }
      }
    }
  });
});
