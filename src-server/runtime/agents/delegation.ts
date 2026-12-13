import type {
  AgentDelegationContext,
  AgentDelegationPolicy,
  AgentSpec,
} from '@kontourai/station-contracts/agent';
import { BUILTIN_DELEGATION_DENIALS } from '@kontourai/station-contracts/agent';
import {
  type AgentId,
  agentId,
} from '@kontourai/station-contracts/agent-identity';
import {
  type MCPToolNameMappingEntry,
  matchesToolPattern,
} from '../tools/mcp-tool-names.js';

const DEFAULT_DELEGATION_MAX_DEPTH = 2;

/** @deprecated Import BUILTIN_DELEGATION_DENIALS for the source catalog. */
export const DEFAULT_CHILD_BLOCKED_TOOLS = BUILTIN_DELEGATION_DENIALS.map(
  ({ pattern }) => pattern,
);

function resolveDelegationPolicy(
  spec?: AgentSpec | null,
): Required<AgentDelegationPolicy> {
  return {
    maxDepth: spec?.delegation?.maxDepth ?? DEFAULT_DELEGATION_MAX_DEPTH,
    allowedTools: [...(spec?.delegation?.allowedTools ?? [])],
    blockedTools: [
      ...DEFAULT_CHILD_BLOCKED_TOOLS,
      ...(spec?.delegation?.blockedTools ?? []),
    ],
    // Owner decision (2026-11-28): a delegated child's approval requests
    // reach a person like its parent's do. Only an Agent whose policy says
    // `denyApprovals: true` has its children's requests denied.
    denyApprovals: spec?.delegation?.denyApprovals ?? false,
  };
}

/**
 * A delegating session is already at its Agent's `maxDepth`. Thrown by the one
 * derivation below, so Station's own engine (`mcp-manager.ts`) and the REST
 * handlers behind `delegate_task`/`send_message` refuse the same depth.
 */
class DelegationDepthLimitError extends Error {
  readonly code = 'delegation_depth_exceeded' as const;
  constructor(maxDepth: number) {
    super(
      `Delegation depth limit reached (${maxDepth}). Start a fresh top-level conversation to delegate again.`,
    );
    this.name = 'DelegationDepthLimitError';
  }
}

class DelegationPolicyLimitError extends Error {
  readonly code = 'delegation_lineage_unavailable' as const;
  constructor() {
    super('Delegation allowlist ancestry exceeds 64 groups.');
    this.name = 'DelegationPolicyLimitError';
  }
}

/**
 * The ONE derivation of a delegated child's context from its parent: the
 * parent Agent, its conversation, its Agent spec's delegation policy and the
 * parent's own recorded context. Every input is a fact the caller's runtime
 * or Station's records hold, never a model's tool argument (#2601).
 */
export function createChildDelegationContext(options: {
  agentSlug: AgentId | string;
  conversationId?: string;
  sessionId?: string;
  spec?: AgentSpec | null;
  current?: AgentDelegationContext;
}): AgentDelegationContext {
  const policy = resolveDelegationPolicy(options.spec);
  const currentDepth = options.current?.depth ?? 0;
  const maxDepth = Math.min(
    policy.maxDepth,
    options.current?.maxDepth ?? policy.maxDepth,
  );
  if (currentDepth >= maxDepth) {
    throw new DelegationDepthLimitError(maxDepth);
  }
  const blockedTools = [
    ...new Set([
      ...policy.blockedTools,
      ...(options.current?.blockedTools ?? []),
    ]),
  ];

  const inherited = (options.current?.toolAllowlistConstraints ?? []).map(
    (group) => [...group],
  );
  if (options.current?.allowedTools?.length)
    inherited.push([...options.current.allowedTools]);
  if (inherited.length > 64) throw new DelegationPolicyLimitError();

  return {
    mode: 'isolated-child',
    depth: currentDepth + 1,
    maxDepth,
    parentAgentSlug: agentId(options.agentSlug),
    parentConversationId: options.conversationId,
    ...(options.sessionId ? { parentSessionId: options.sessionId } : {}),
    rootAgentSlug: options.current?.rootAgentSlug ?? agentId(options.agentSlug),
    rootConversationId:
      options.current?.rootConversationId ?? options.conversationId,
    ...(policy.allowedTools.length > 0
      ? { allowedTools: policy.allowedTools }
      : {}),
    ...(inherited.length ? { toolAllowlistConstraints: inherited } : {}),
    ...(blockedTools.length > 0 ? { blockedTools } : {}),
    ...(policy.denyApprovals || options.current?.denyApprovals
      ? { denyApprovals: true }
      : {}),
  };
}

export function isDelegatedToolAllowed(options: {
  toolName: string;
  delegation?: AgentDelegationContext;
  toolNameMapping: Map<string, MCPToolNameMappingEntry>;
}): boolean {
  const delegation = options.delegation;
  if (!delegation) {
    return true;
  }

  if (
    delegation.allowedTools?.length &&
    !matchesToolPattern(
      options.toolName,
      delegation.allowedTools,
      options.toolNameMapping,
    )
  ) {
    return false;
  }

  if (
    delegation.toolAllowlistConstraints?.some(
      (group) =>
        !matchesToolPattern(options.toolName, group, options.toolNameMapping),
    )
  ) {
    return false;
  }

  if (
    delegation.blockedTools?.length &&
    matchesToolPattern(
      options.toolName,
      delegation.blockedTools,
      options.toolNameMapping,
    )
  ) {
    return false;
  }

  return true;
}
