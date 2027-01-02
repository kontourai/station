import { resolve } from 'node:path';
import {
  type ReviewBindingV1,
  type ReviewDefaultsV1,
  STATION_AGENT_PLUGIN_EXTENSION_ID,
} from '@kontourai/station-contracts/agent-plugin';
import {
  PUBLIC_STATION_HANDSHAKE_PATH,
  parsePublicStationHandshake,
  STATION_COMPAT_MIN_SERVER_PROTOCOL,
  STATION_COMPAT_PROTOCOL_VERSION,
} from '@kontourai/station-contracts/environment-security';
import { compareWorkReview } from '@kontourai/station-contracts/work-review';
import {
  fetchAgentCatalog,
  getJson,
  getProjectWorkFacts,
  listProjectViews,
  listProjectWorkspacePanes,
  StationHttpError,
} from '@kontourai/station-sdk/client';
import { inspectPluginReview } from '@kontourai/station-shared/agent-plugin-review';
import { readBoundedRegularFileSync } from '@kontourai/station-shared/regular-file';
import {
  cliRequestScope,
  configureApiCredential,
  parseCoreArgs,
  printJson,
  resolveApiBase,
} from './core-api.js';
import { INVOKED_CWD } from './helpers.js';

async function checkView(
  apiBase: string,
  project: { id: string; slug: string },
  view: NonNullable<ReviewDefaultsV1['view']>,
) {
  const { descriptorId, version } = view;
  const catalog = await listProjectWorkspacePanes(apiBase, project.slug).catch(
    (error) => {
      if (error instanceof StationHttpError && error.status === 404)
        return undefined;
      throw error;
    },
  );
  if (
    !catalog ||
    catalog.version !== version ||
    catalog.projectId !== project.id ||
    catalog.projectSlug !== project.slug
  )
    return `Optional view ${descriptorId}: no matching Project pane catalog ${version}`;
  const descriptor = catalog.descriptors.find(
    (item) => item.id === descriptorId && item.provenance.origin === 'builtin',
  );
  if (!descriptor) return `Missing optional view: ${descriptorId}`;
  if (descriptor.version !== version)
    return `Optional view ${descriptorId}: incompatible version ${descriptor.version}, expected ${version}`;
  const available = catalog.availability?.some(
    (item) =>
      item.descriptorId === descriptorId &&
      item.availability.state === 'available',
  );
  if (!available) return `Optional view unavailable: ${descriptorId}`;
  return undefined;
}

async function checkHost(
  apiBase: string,
  binding: ReviewBindingV1,
  effective: ReviewDefaultsV1,
) {
  const response = await getJson(apiBase + PUBLIC_STATION_HANDSHAKE_PATH, {
    authentication: 'omit',
  });
  const host = response.ok
    ? parsePublicStationHandshake(await response.json())
    : undefined;
  if (!host?.environmentId)
    throw new Error('Unsupported host: expected a Station v1 handshake');
  if (
    host.compatibility.minClientProtocol > STATION_COMPAT_PROTOCOL_VERSION ||
    host.compatibility.protocolVersion < STATION_COMPAT_MIN_SERVER_PROTOCOL
  )
    throw new Error('Unsupported host: incompatible Station protocol version');
  const projects = await listProjectViews(apiBase);
  const project = projects.find((item) => item.id === binding.project);
  if (!project) throw new Error(`Unresolved local Project: ${binding.project}`);
  const roles = (['coordinator', 'reviewer'] as const).filter(
    (role) => effective[role] !== null,
  );
  if (roles.length) {
    const catalog = await fetchAgentCatalog(apiBase);
    if (catalog.catalogState)
      throw new Error(
        'Agent catalog is reconciling. Check the binding again when current.',
      );
    for (const role of roles) {
      const slug = binding.agents[role];
      const agent = catalog.agents.find((item) => item.slug === slug);
      if (!agent || (agent.project && agent.project !== project.slug))
        throw new Error(`Unresolved local ${role} Agent: ${slug}`);
      if (
        agent.available === false ||
        agent.readiness ||
        agent.activationFailure
      )
        throw new Error(`Unavailable ${role} Agent: ${slug}`);
      const selection = effective[role];
      if (
        Array.isArray(selection) &&
        selection.length &&
        (!Array.isArray(agent.unsupportedProfileCapabilities) ||
          agent.unsupportedProfileCapabilities.includes('skills'))
      )
        throw new Error(
          `Unsupported host or engine: ${role} Agent ${slug} lacks confirmed Skill support`,
        );
    }
  }
  const warnings: string[] = [];
  if (effective.view) {
    const warning = await checkView(apiBase, project, effective.view);
    if (warning) warnings.push(warning);
  }
  if (effective.routine && !host.capabilities?.projectSchedules)
    warnings.push(
      'Optional routine: host does not advertise Project schedules',
    );
  return {
    environmentId: host.environmentId,
    projectId: project.id,
    projectSlug: project.slug,
    warnings,
  };
}

export async function runPluginReview(args: string[]) {
  const parsed = parseCoreArgs(args);
  const { flags, positionals } = parsed;
  const check = flags['check-host'] === true;
  const compare = flags.compare;
  const allowed = [
    'binding',
    'manifest',
    ...(check
      ? ['check-host', 'station', 'api-base', 'credential', 'compare']
      : []),
  ];
  if (
    positionals.length !== 1 ||
    (compare !== undefined && compare !== 'private' && compare !== 'room') ||
    Object.keys(flags).some((key) => !allowed.includes(key)) ||
    (flags.binding !== undefined &&
      (typeof flags.binding !== 'string' || !flags.binding)) ||
    (flags.manifest !== undefined && flags.manifest !== true) ||
    (check && (!flags.binding || flags.manifest))
  )
    throw new Error(
      'Usage: station plugin review <plugin> [--binding=<json>] [--manifest | --check-host [--compare=private|room]]',
    );
  let local: unknown;
  if (typeof flags.binding === 'string') {
    const text = readBoundedRegularFileSync(
      resolve(INVOKED_CWD, flags.binding),
      64 * 1024,
    );
    if (!text)
      throw new Error('Expected a local review binding file up to 64 KiB');
    local = JSON.parse(text);
  }
  const result = inspectPluginReview(
    resolve(INVOKED_CWD, positionals[0]),
    local,
  );
  if (flags.manifest) {
    // Only portable preferences cross this boundary. Never serialize local Agent or Project references.
    const review =
      result.manifest.extensions?.[STATION_AGENT_PLUGIN_EXTENSION_ID]?.review;
    if (!review) throw new Error('Expected a review');
    review.defaults = result.effective;
    printJson(result.manifest);
    return;
  }
  let host = null;
  let comparison: ReturnType<typeof compareWorkReview> | undefined;
  if (check && result.binding) {
    const apiBase = resolveApiBase(parsed);
    configureApiCredential(parsed, apiBase);
    const { projectSlug, ...checked } = await checkHost(
      apiBase,
      result.binding,
      result.effective,
    );
    host = checked;
    if (compare) {
      const page = await getProjectWorkFacts(
        cliRequestScope(apiBase),
        {
          audience: compare,
          projectId: checked.projectId,
          projectSlug,
        },
        { limit: 50 },
      );
      comparison = compareWorkReview(page, {
        packageDigest: result.source.packageDigest,
        order: result.effective.order,
      });
    }
  }
  printJson({ ...result, host, comparison });
}
