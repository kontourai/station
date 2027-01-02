import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { opendir, readdir, rmdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { LayoutConfig } from '@kontourai/station-contracts/layout';
import type {
  ProjectConfig,
  ProjectCreationRequest,
} from '@kontourai/station-contracts/project';
import { acquireFileMutationLockAsync } from '@kontourai/station-shared/lifecycle-events';
import { z } from 'zod/v3';
import { FileStorageNotFoundError } from '../../domain/project-file-transactions.js';
import type { IStorageAdapter } from '../../domain/storage-adapter.js';
import { createLogger } from '../../utils/logger.js';
import { expandTilde } from '../../utils/paths.js';
import { JsonFileStore } from '../infra/json-store.js';
import { ProjectDeletionCleanup } from './project-deletion-cleanup.js';
import {
  defaultedProjectWorkingDirectory,
  type NewFolder,
  type ProjectService,
} from './project-service.js';
import type { RepositoryAcquisitionService } from './repository-acquisition-service.js';

const logger = createLogger({ name: 'project-creation' });
/** Startup leaves an attempt alone that another process still works on. */
const STARTUP_LOCK_WAIT_MS = 25;

const warnUnfinished = (error: unknown, requestId?: string) =>
  logger.warn('An interrupted Project creation could not be finished', {
    ...(requestId ? { requestId } : {}),
    error: error instanceof Error ? error.message : String(error),
  });

const recordSchema = z
  .object({
    requestId: z.string().uuid(),
    projectId: z.string().uuid(),
    request: z.record(z.unknown()),
    phase: z.enum(['creating', 'created']),
    /** The Project was deleted. What was asked for is gone from here too. */
    deleted: z.literal(true).optional(),
    starter: z
      .object({
        catalogId: z.string().min(1),
        id: z.string().uuid(),
        phase: z.enum(['applying', 'applied']),
      })
      .strict()
      .optional(),
  })
  .strict();
type CreationRecord = z.infer<typeof recordSchema>;

/**
 * Kept beside the request from before the Project is made until it exists.
 * While it is there, the Project was never made. A request that says `creating`
 * without it may name a Project that was made and deleted since, so that one is
 * never made again. An older Station ignores this file.
 */
const attemptSchema = z
  .object({
    /** The workspace folder this attempt makes; absent when it was there. */
    makesFolder: z.string().min(1).optional(),
  })
  .strict();
type CreationAttempt = z.infer<typeof attemptSchema>;

/** Makes the Project under its reserved identity. */
export type PublishProject = (
  projectId: string,
  request: Record<string, unknown>,
  /** For a Project that names no folder: what an earlier attempt made. */
  newFolder?: NewFolder,
) => Promise<ProjectConfig>;

/** Gives a Project that exists the parts it misses. */
export type CompleteProject = ProjectService['completeProject'];

export class ProjectCreationConflict extends Error {}
/** The same request is being worked on right now. */
export class ProjectCreationRunning extends Error {}

/** Makes a requested Project, for the create route and for startup alike. */
export function requestedProjectPublisher(
  projects: Pick<ProjectService, 'createProject'>,
  acquisitions: Pick<RepositoryAcquisitionService, 'projectSource'>,
) {
  return async (
    reservedId: string | undefined,
    request: Record<string, unknown>,
    newFolder?: NewFolder,
  ): Promise<ProjectConfig> => {
    const {
      parentDirectory,
      repositoryAcquisitionId,
      starterLayoutId: _starterLayoutId,
      slugFromName,
      ...input
    } = request;
    const acquired = repositoryAcquisitionId
      ? await acquisitions.projectSource(
          String(repositoryAcquisitionId),
          typeof input.workingDirectory === 'string' && input.workingDirectory
            ? resolve(expandTilde(input.workingDirectory))
            : undefined,
        )
      : {};
    // The create route's schema admitted this request before it was saved.
    const config = { ...input, ...acquired } as Parameters<
      ProjectService['createProject']
    >[0];
    return projects.createProject(
      config,
      reservedId,
      slugFromName === true ? 'from-name' : 'chosen',
      {
        ...newFolder,
        ...(typeof parentDirectory === 'string'
          ? { parent: parentDirectory }
          : {}),
      },
    );
  };
}

/**
 * A creation intent is durable before publication. An attempt that ended before
 * the Project existed is finished at the next start, or cleaned up when that is
 * not possible. Unknown outcomes are never replayed.
 */
export class ProjectCreationService {
  private readonly root: string;
  constructor(
    private readonly homeDir: string,
    private readonly storage: Pick<
      IStorageAdapter,
      'getProject' | 'listProjects' | 'listLayouts' | 'getLayout'
    >,
  ) {
    this.root = join(homeDir, 'project-creation-requests');
  }
  private store(id: string) {
    z.string().uuid().parse(id);
    return new JsonFileStore<CreationRecord | null>(
      join(this.root, id, 'operation.json'),
      null,
      {
        onCorruption: 'throw',
        durableAtomicWrite: true,
        maxReadBytes: 65536,
      },
    );
  }
  private attempt(id: string) {
    return new JsonFileStore<CreationAttempt | null>(
      this.attemptPath(id),
      null,
      { onCorruption: 'throw', durableAtomicWrite: true, maxReadBytes: 8192 },
    );
  }
  private attemptPath(id: string) {
    return join(this.root, z.string().uuid().parse(id), 'attempt.json');
  }

  /** The attempt first: a request without it is never finished by itself. */
  private begin(record: CreationRecord) {
    const { slug, workingDirectory } = record.request;
    const folder =
      typeof workingDirectory === 'string' && workingDirectory.trim()
        ? undefined
        : defaultedProjectWorkingDirectory(String(slug));
    this.attempt(record.requestId).write(
      folder && !existsSync(folder) ? { makesFolder: folder } : {},
    );
    this.store(record.requestId).write(record);
  }

  /** Makes the Project of a saved request. Callers hold its operation lock. */
  private async publish(
    record: CreationRecord,
    publish: PublishProject,
  ): Promise<ProjectConfig> {
    let project: ProjectConfig;
    try {
      project = await publish(
        record.projectId,
        JSON.parse(JSON.stringify(record.request)),
        {
          folder: this.attempt(record.requestId).read()?.makesFolder,
          announce: (makesFolder) =>
            this.attempt(record.requestId).write({ makesFolder }),
        },
      );
      if (project.id !== record.projectId)
        throw new Error(
          'Project publication did not retain the reserved identity.',
        );
    } catch (error) {
      let made: boolean;
      try {
        made = this.observe(record).phase === 'created';
      } catch {
        // Projects can't be read now. The next start finds out and finishes.
        throw error;
      }
      if (made) this.finish(record);
      else await this.discard(record);
      throw error;
    }
    this.finish(record);
    return project;
  }

  /** The Project exists. From here on nothing may make it again. */
  private finish(record: CreationRecord) {
    rmSync(this.attemptPath(record.requestId), { force: true });
    this.store(record.requestId).write({ ...record, phase: 'created' });
  }

  /**
   * The Project was not made. Takes back the folder this attempt made, only
   * while it is empty, and then the request, which reads as absent from then on.
   */
  private async discard(record: CreationRecord) {
    const id = record.requestId;
    const made = attemptSchema.safeParse(this.attempt(id).read());
    if (made.success && made.data.makesFolder)
      await rmdir(made.data.makesFolder).catch(() => {});
    rmSync(join(this.root, id, 'operation.json'), { force: true });
    rmSync(this.attemptPath(id), { force: true });
  }

  /**
   * At startup, before anyone can delete a Project: finish what was cut off,
   * and give a Project that was made the parts it still misses. Whatever is
   * wrong with the files here, Station still starts.
   */
  async finishInterrupted(
    publish: PublishProject,
    complete: CompleteProject,
  ): Promise<void> {
    if (!existsSync(this.root)) return;
    try {
      for await (const entry of await opendir(this.root)) {
        const id = entry.name;
        if (!entry.isDirectory() || !z.string().uuid().safeParse(id).success)
          continue;
        if (!existsSync(this.attemptPath(id))) {
          await this.completeOne(id, complete);
          continue;
        }
        const release = await acquireFileMutationLockAsync(
          join(this.root, id, 'operation.mutation'),
          { timeoutMs: STARTUP_LOCK_WAIT_MS },
        ).catch(() => undefined);
        if (!release) continue;
        try {
          await this.finishOne(id, publish);
        } catch (error) {
          warnUnfinished(error, id);
        }
        await this.completeOne(id, complete);
        await release().catch((error: unknown) => warnUnfinished(error, id));
      }
    } catch (error) {
      warnUnfinished(error);
    }
  }

  /** A Project whose request is known here is only done with all its parts. */
  private async completeOne(id: string, complete: CompleteProject) {
    let project: ProjectConfig | undefined;
    try {
      const record = this.read(id);
      project = record ? this.observe(record).project : undefined;
      if (!project) return;
      const result = await complete(project.slug);
      if (result.state === 'completed')
        logger.info('An interrupted Project got its missing identity', {
          project: project.slug,
        });
      if (result.state === 'incomplete') throw new Error(result.reason);
    } catch (error) {
      // A receipt that can't be read names no Project; it is reported where
      // it is used.
      if (project)
        logger.warn(
          'A Project has no identity, so its channels stay closed until its setup is finished',
          {
            project: project.slug,
            error: error instanceof Error ? error.message : String(error),
          },
        );
    }
  }

  private async finishOne(id: string, publish: PublishProject) {
    const record = this.read(id);
    if (!record) rmSync(this.attemptPath(id), { force: true });
    else if (
      record.phase === 'created' ||
      this.observe(record).phase === 'created'
    )
      this.finish(record);
    else if (!(await this.deletionBegan(record)))
      await this.publish(record, publish);
  }

  /**
   * Its deletion isn't cleaned up yet, so the Project isn't missing because
   * nobody made it. The cleanup closes the request.
   */
  private async deletionBegan({ projectId }: CreationRecord) {
    const open = await new ProjectDeletionCleanup(this.homeDir, {
      steps: [],
      report: (message, meta) => logger.warn(message, meta),
    }).unfinished();
    return open.some(({ id }) => id === projectId);
  }

  private read(id: string): CreationRecord | null {
    const value = this.store(id).read();
    if (value === null) return null;
    const record = recordSchema.parse(value);
    if (
      record.requestId !== id ||
      typeof record.request.slug !== 'string' ||
      !record.request.slug
    ) {
      throw new Error('Project creation receipt does not match its request.');
    }
    if (
      record.starter &&
      record.starter.catalogId !== record.request.starterLayoutId
    )
      throw new Error('Starter receipt does not match its creation request.');
    return record;
  }
  private observe(record: CreationRecord): ProjectCreationRequest {
    const requestedSlug = String(record.request.slug);
    let project: ProjectConfig | undefined;
    try {
      const candidate = this.storage.getProject(requestedSlug);
      if (candidate.id === record.projectId) project = candidate;
    } catch (error) {
      if (!(error instanceof FileStorageNotFoundError)) throw error;
    }
    if (!project) {
      const moved = this.storage
        .listProjects()
        .find((candidate) => candidate.id === record.projectId);
      if (moved) {
        const candidate = this.storage.getProject(moved.slug);
        if (candidate.id === record.projectId) project = candidate;
      }
    }
    return {
      requestId: record.requestId,
      projectId: record.projectId,
      phase: project
        ? 'created'
        : record.phase === 'created'
          ? 'unavailable'
          : 'uncertain',
      ...(project ? { project } : {}),
      ...(record.starter
        ? { starter: this.observeStarter(record, project) }
        : {}),
    };
  }
  private observeStarter(
    record: CreationRecord,
    project?: ProjectConfig,
  ): NonNullable<ProjectCreationRequest['starter']> {
    const starter = record.starter;
    if (!starter) throw new Error('Starter receipt is absent.');
    let layout: LayoutConfig | undefined;
    if (project) {
      const entry = this.storage
        .listLayouts(project.slug)
        .find((candidate) => candidate.id === starter.id);
      if (entry) {
        const candidate = this.storage.getLayout(project.slug, entry.slug);
        if (candidate.id === starter.id) layout = candidate;
      }
    }
    return {
      catalogId: starter.catalogId,
      layoutId: starter.id,
      phase: layout
        ? 'applied'
        : starter.phase === 'applied'
          ? 'unavailable'
          : 'uncertain',
      ...(layout ? { layoutSlug: layout.slug } : {}),
    };
  }
  async applyStarter(
    id: string,
    projectSlug: string,
    catalogId: string,
    publish: (
      reservedLayoutId: string,
      expectedProjectId: string,
    ) => Promise<LayoutConfig>,
    retryUncertain = false,
  ): Promise<LayoutConfig> {
    const directory = join(this.root, z.string().uuid().parse(id));
    mkdirSync(directory, { recursive: true });
    const release = await acquireFileMutationLockAsync(
      join(directory, 'operation.mutation'),
    );
    try {
      const record = this.read(id);
      if (!record || record.request.starterLayoutId !== catalogId)
        throw new ProjectCreationConflict(
          'The creation request did not select this starter.',
        );
      const observed = this.observe(record);
      if (
        observed.phase !== 'created' ||
        !observed.project ||
        observed.project.slug !== projectSlug
      )
        throw new ProjectCreationConflict(
          'The original Project is unavailable.',
        );
      if (record.starter) {
        if (record.starter.catalogId !== catalogId)
          throw new ProjectCreationConflict('The starter selection changed.');
        if (
          observed.starter?.phase === 'applied' &&
          observed.starter.layoutSlug
        ) {
          const layout = this.storage.getLayout(
            projectSlug,
            observed.starter.layoutSlug,
          );
          this.store(id).write({
            ...record,
            phase: 'created',
            starter: { ...record.starter, phase: 'applied' },
          });
          return layout;
        }
        if (record.starter.phase === 'applied' || !retryUncertain)
          throw new ProjectCreationConflict(
            'Starter outcome is unresolved or unavailable.',
          );
      }
      const starter = {
        catalogId,
        id: record.starter?.id ?? randomUUID(),
        phase: 'applying' as const,
      };
      this.store(id).write({ ...record, phase: 'created', starter });
      const layout = await publish(starter.id, observed.project.id);
      if (layout.id !== starter.id)
        throw new Error(
          'Starter publication did not retain its reserved identity.',
        );
      this.store(id).write({
        ...record,
        phase: 'created',
        starter: { ...starter, phase: 'applied' },
      });
      return layout;
    } finally {
      await release();
    }
  }

  /**
   * The Project is gone, and with it what was asked for when it was made. The
   * bare receipt stays: a late repeat of the request must not make the Project
   * again.
   */
  async forgetProject(projectId: string): Promise<void> {
    if (!existsSync(this.root)) return;
    for (const id of await readdir(this.root)) {
      if (!z.string().uuid().safeParse(id).success) continue;
      if (this.read(id)?.projectId !== projectId) continue;
      const release = await acquireFileMutationLockAsync(
        join(this.root, id, 'operation.mutation'),
      );
      try {
        this.store(id).writeForGood({
          requestId: id,
          projectId,
          request: { slug: 'deleted' },
          phase: 'created',
          deleted: true,
        });
        // It can name the Project's folder.
        rmSync(this.attemptPath(id), { force: true });
      } finally {
        await release();
      }
    }
  }

  get(id: string): ProjectCreationRequest | null {
    const record = this.read(id);
    return record ? this.observe(record) : null;
  }
  async create(
    id: string,
    raw: Record<string, unknown>,
    publish: PublishProject,
  ): Promise<ProjectCreationRequest> {
    z.string().uuid().parse(id);
    const serialized = JSON.stringify(raw);
    if (
      Buffer.byteLength(serialized) > 32768 ||
      typeof raw.slug !== 'string' ||
      !raw.slug.trim()
    ) {
      throw new ProjectCreationConflict(
        'A durable creation request needs an explicit slug and an input no larger than 32 KiB.',
      );
    }
    const request: Record<string, unknown> = JSON.parse(serialized);
    const directory = join(this.root, id);
    mkdirSync(directory, { recursive: true });
    const release = await acquireFileMutationLockAsync(
      join(directory, 'operation.mutation'),
    ).catch((error: unknown) => {
      if (error instanceof Error && / is held\b/.test(error.message))
        throw new ProjectCreationRunning(
          'This Project is still being created.',
        );
      throw error;
    });
    try {
      const prior = this.read(id);
      if (prior) {
        if (prior.deleted) return this.observe(prior);
        if (!isDeepStrictEqual(prior.request, request)) {
          throw new ProjectCreationConflict(
            'This creation request already names different Project inputs.',
          );
        }
        const observed = this.observe(prior);
        if (observed.phase === 'created' && prior.phase !== 'created') {
          this.finish(prior);
        }
        if (
          observed.phase !== 'uncertain' ||
          !existsSync(this.attemptPath(id)) ||
          (await this.deletionBegan(prior))
        )
          return observed;
        const project = await this.publish(prior, publish);
        return {
          requestId: id,
          projectId: project.id,
          phase: 'created',
          project,
        };
      }
      const record: CreationRecord = {
        requestId: id,
        projectId: randomUUID(),
        request,
        phase: 'creating',
      };
      this.begin(record);
      const project = await this.publish(record, publish);
      return {
        requestId: id,
        projectId: project.id,
        phase: 'created',
        project,
      };
    } finally {
      await release();
    }
  }
}
