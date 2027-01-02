import fs from 'node:fs';
import path from 'node:path';

/** Source labels for package-contributed skills (extends the skill config
 * `source` vocabulary in config-loader-storage). */
export type CanonicalSkillSourceLabel =
  | 'flow-agents'
  | `agent-plugin:${string}`;

/** A read-only directory of SKILL.md skill folders contributed by a package. */
export interface CanonicalSkillSource {
  /** Directory whose children are `<skill-name>/SKILL.md` folders. */
  root: string;
  /** Captured first-party source generation, checked at disclosure time. */
  isCurrent?: () => boolean;
  /** Host-observed identity of the installed artifact captured at discovery. */
  packageRevision?: {
    incarnation: string;
    materialization: string;
    contentDigest: string;
  };
  /** Source label surfaced in skill listings (e.g. 'flow-agents'). */
  label: CanonicalSkillSourceLabel;
  /** Declared by the portable manifest, without any trust implication. */
  pluginAuthor?: string;
  /** Version of the providing package, when known. */
  version?: string;
  /** Read-only Agent Plugin skills are plugin-owned rather than package-owned. */
  origin?: 'package' | 'plugin';
  /** Retain package ownership for legacy-scan exclusion without discovery. */
  excludeOnly?: boolean;
  /** Agent Plugins discover immediate children only; other sources retain recursion. */
  immediateOnly?: boolean;
  /** Apply the Agent Skills specification before registration. */
  validateAgentSkills?: boolean;
  /** Files and linked resources must remain within this resolved package root. */
  containmentRoot?: string;
}

function hasSkillFolders(root: string): boolean {
  try {
    return fs
      .readdirSync(root, { withFileTypes: true })
      .some(
        (entry) =>
          entry.isDirectory() &&
          fs.existsSync(path.join(root, entry.name, 'SKILL.md')),
      );
  } catch {
    return false;
  }
}

/**
 * A deliberate operator override pins one read-only root. The Flow Agents
 * dependency supplies workflow contracts, never an enrollment decision.
 */
export function operatorSkillSources(
  env: NodeJS.ProcessEnv = process.env,
): CanonicalSkillSource[] {
  const root = env.FLOW_AGENTS_SKILLS_ROOT;
  return root && hasSkillFolders(root)
    ? [{ root: path.resolve(root), label: 'flow-agents' }]
    : [];
}
