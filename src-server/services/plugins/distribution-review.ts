import { lstatSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  isAgentPluginName,
  STATION_AGENT_PLUGIN_EXTENSION_ID,
} from '@kontourai/station-contracts/agent-plugin';
import type { DistributionProfile } from '@kontourai/station-contracts/distribution';
import type { WorkReviewSelection } from '@kontourai/station-contracts/work-review';
import { inspectPluginReview } from '@kontourai/station-shared/agent-plugin-review';

/** Inspect one inert, single-file offer on demand. No search or plugin installation. */
export function readDistributionReview(
  pin: DistributionProfile['review'],
  home: string,
  appRoot = process.cwd(),
): WorkReviewSelection | null {
  if (!pin || !isAgentPluginName(pin.name)) return null;
  try {
    if (pin.source !== 'local' && pin.source !== 'bundled') return null;
    let directory = pin.source === 'local' ? home : appRoot;
    const root = pin.source === 'local' ? ['config'] : ['examples', 'registry'];
    for (const segment of [...root, 'reviews', pin.name]) {
      directory = join(directory, segment);
      if (!lstatSync(directory).isDirectory()) return null;
    }
    // Refuse other package trees before inspection can walk Skill directories.
    const files = readdirSync(directory, { withFileTypes: true });
    if (
      files.length !== 1 ||
      files[0].name !== 'plugin.json' ||
      !files[0].isFile()
    )
      return null;
    const { source, manifest, effective, skills } =
      inspectPluginReview(directory);
    const review =
      manifest.extensions?.[STATION_AGENT_PLUGIN_EXTENSION_ID]?.review;
    if (
      !review ||
      source.name !== pin.name ||
      source.packageDigest !== pin.packageDigest ||
      skills.length ||
      effective.reviewer !== null ||
      effective.coordinator !== null ||
      effective.view !== null ||
      effective.routine !== null
    )
      return null;
    const { name, author, version, packageDigest } = source;
    return {
      name,
      author,
      version,
      packageDigest,
      question: review.question,
      order: effective.order,
    };
  } catch {
    // Losing an optional package must leave work, approvals and recovery reachable.
    return null;
  }
}
