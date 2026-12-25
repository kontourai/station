import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { AgentStewardshipStore } from '../../../agents/agent-stewardship-store.js';
import { DeviceShareStore } from '../../../devices/device-shares.js';
import { DiscordGatewayConfigurationStore } from '../../../discord/discord-gateway-config-store.js';
import { ToolLibraryService } from '../../../plugins/tool-library-service.js';
import {
  PullRequestFeedbackStore,
  pullRequestFeedbackStorePath,
} from '../../../pull-requests/pull-request-feedback-store.js';
import { ProjectBindingsStore } from '../../project-binding-store.js';
import { ProjectS3Sources } from '../../project-s3-sources.js';
import { ProposedChangeService } from '../../proposed-change-service.js';

const at = '2026-12-01T00:00:00.000Z';

/**
 * Puts something of `project` into every store that `projectStoreSteps`
 * cleans, with `word` wherever a store keeps a name, an address or a text.
 */
export async function fillProjectStores(
  home: string,
  project: { id: string; slug: string },
  word: string,
): Promise<void> {
  const { id, slug } = project;
  const allow = async () => {};
  const file = (path: string, value: unknown) => {
    mkdirSync(dirname(join(home, path)), { recursive: true });
    writeFileSync(join(home, path), JSON.stringify(value));
  };
  await new ProjectBindingsStore(home).upsertProjectBinding({
    projectId: id,
    resourceId: 'primary',
    kind: 'git-checkout',
    path: `/work/${word}`,
    remotes: [`https://example.test/${word}.git`],
    verifiedAt: 1,
    state: 'bound',
  });
  await new ProjectS3Sources(home, () => true).attach(
    {
      id: randomUUID(),
      projectId: id,
      displayName: word,
      accountId: '123456789012',
      region: 'us-west-2',
      bucket: 'fixture-bucket',
      prefix: `${word}/`,
      profile: 'fixture-only',
    },
    'operator',
    { assertCurrent() {} },
  );
  new DeviceShareStore(home).add(
    id,
    {
      hostId: 'local',
      platform: 'ios',
      deviceId: randomUUID().toUpperCase(),
      label: word,
    },
    'operator',
  );
  const discord = new DiscordGatewayConfigurationStore(home);
  const configured = discord.read();
  discord.write({
    ...configured,
    identities: [
      ...(configured.identities ?? []),
      {
        discordUserId: `user-${id}`.slice(0, 9),
        stationIdentity: 'operator',
        projectFileProjects: [slug],
      },
    ],
  });
  const stewardship = new AgentStewardshipStore(home);
  await stewardship.saveTeam(
    id,
    {
      name: word,
      members: [{ id: 'reviewer', revision: 'a'.repeat(64) }],
      expectedRevision: 0,
    },
    allow,
  );
  const tools = new ToolLibraryService(home);
  await tools.setPolicy(id, { mode: 'selected', sources: [word] }, 1, allow);
  await tools.request(
    {
      projectId: id,
      projectSlug: slug,
      projectName: word,
      requesterId: 'human:deployment:theo',
      requesterName: 'Theo',
      sourceId: 'github',
      sourceKind: 'integration',
      sourceName: 'GitHub',
    },
    allow,
  );
  await new ProposedChangeService(home).create({
    sessionId: 'session-1',
    projectId: id,
    path: 'README.md',
    changeType: 'modify',
    contentKind: 'markdown',
    baseSnapshot: { content: 'old' },
    proposedSnapshot: { content: word },
    sourceRuntime: 'claude',
    createdAt: at,
  });
  const feedback = new PullRequestFeedbackStore(
    pullRequestFeedbackStorePath(home),
  );
  try {
    feedback.writeProjectDefaults({
      projectId: id,
      projectCreatedAt: at,
      settings: {
        fixFailingChecks: true,
        addressReviewComments: true,
        reviewEachHead: false,
      },
      setBy: word,
      now: at,
    });
    feedback.writeHeadReview({
      prKey: `github.com/example/${slug}#1`,
      headSha: 'a'.repeat(40),
      projectSlug: slug,
      state: 'reviewed',
      requiredIds: [],
      findings: [
        {
          id: 'finding',
          file: 'README.md',
          line: 1,
          severity: 'low',
          confidence: 'high',
          basis: 'read',
          summary: word,
          stateOrInput: word,
          wrongOutcome: word,
          required: false,
        },
      ],
      others: 0,
      startedAt: at,
      settledAt: at,
      rerun: 0,
    });
    feedback.recordHeadReviewRequest({
      requestId: randomUUID(),
      projectSlug: slug,
      prKey: `github.com/example/${slug}#1`,
      headSha: 'a'.repeat(40),
      at,
    });
  } finally {
    feedback.close();
  }
  // Written as their services write them; those need a repository or a caller.
  const digest = createHash('sha256').update(id).digest('hex');
  const configuration = join('project-working-configuration', `${digest}.json`);
  file(configuration, { projectId: id, draft: { rules: [word] } });
  file(`${configuration}.previous`, {
    projectId: id,
    draft: { rules: [word] },
  });
  file(join('operator-setup', `${randomUUID()}.json`), {
    projectId: id,
    projectSlug: slug,
    command: `make ${word}`,
  });
  file(join('knowledge-document-imports', randomUUID(), 'operation.json'), {
    expectedRoot: { projectId: id },
    documents: [{ filename: `${word}.md` }],
  });
  const request = randomUUID();
  file(join('project-creation-requests', request, 'operation.json'), {
    requestId: request,
    projectId: id,
    request: { slug, name: word, instructions: word },
    phase: 'created',
  });
}

/** Last used models and Factory runs share one file for all Projects. */
export function writeSharedRecords(
  home: string,
  projects: readonly { id: string; slug: string }[],
): void {
  mkdirSync(join(home, 'open-factory'), { recursive: true });
  const runs = projects.map(({ id }) => ({
    id: `run-${id}`,
    projectId: id,
    outputs: { 'build#1': { inference: { text: `An answer for ${id}` } } },
  }));
  writeFileSync(
    join(home, 'open-factory', 'runs.json'),
    JSON.stringify({
      version: 1,
      grants: projects.map(({ id }) => ({ id: `grant-${id}`, projectId: id })),
      runs,
      policies: projects.map(({ id, slug }) => ({
        projectId: id,
        slug,
        runId: `run-${id}`,
        by: 'operator',
        at,
      })),
    }),
  );
  writeFileSync(
    join(home, 'project-chat-last-used.json'),
    JSON.stringify({
      version: 1,
      entries: projects.map(({ id, slug }) => ({
        projectId: id,
        projectSlug: slug,
        userId: 'human:deployment:theo',
        models: [{ agentSlug: 'scout', modelId: 'model-1', startedAt: at }],
        updatedAt: at,
      })),
    }),
  );
}
