import { isDeepStrictEqual } from 'node:util';
/**
 * The personal scope's server-side store (#2061; design decision D1 in
 * `docs/design/shell-ownership-and-boards.md`).
 *
 * A **Board** is a Layout owned by a principal. Before this, "personal" in
 * Station meant either instance-wide — which only works on a single-operator
 * instance — or device-local, which does not follow a person to their phone.
 * These records live under the Station home, keyed by principal, so the same
 * person sees the same Boards from every device they are authenticated on.
 *
 * ## Why a service and not a generic `PersonalScopeStore`
 *
 * The generic shape would be one key-value store keyed by principal with
 * "layouts" as its first artifact kind. It is not built here because there is
 * no second artifact to generalize over yet, and the layout-specific behavior
 * is most of the work: the record shape, its immutable fields, its slug
 * identity, and the owner-scoped paths all belong to Layouts and all already
 * exist in the storage adapter (#2060). A generic wrapper would add a naming
 * layer over one caller and would have to be unwrapped again the moment a
 * second artifact turned out not to be slug-keyed. Personal agents (D1's next
 * consumer) can reuse `layoutOwnerDirectory`'s principal key directly.
 *
 * ## Authorization is by construction, not by filter
 *
 * Every method here takes the owner the CALLER resolved to; nothing accepts a
 * principal from a request. The owner selects a directory
 * (`layouts/personal/<principal-key>/`), so a read for a slug another
 * principal owns does not find a record it then has to refuse — it finds
 * nothing, exactly as a slug nobody owns finds nothing. That is why the
 * route's not-found response for the two cases is the same response rather
 * than two responses a caller could tell apart.
 */
import type {
  LayoutConfig,
  LayoutMetadata,
  LayoutOwner,
  LayoutSubject,
} from '@kontourai/station-contracts/layout';
import type { PrincipalRef } from '@kontourai/station-contracts/principal';
import type { ProjectConfig } from '@kontourai/station-contracts/project';
import type { AgentOwnershipRef } from '@kontourai/station-contracts/project-reference-integrity';
import { personalBoardDefinitionSchema } from '@kontourai/station-sdk/personal-board';
import {
  FileStorageConflictError,
  FileStorageNotFoundError,
} from '../../domain/project-file-transactions.js';
import {
  admitProjectLayoutWrite,
  deriveProjectLayoutWorkingDirectory,
  type ProjectLayoutRefusalBody,
} from '../../routes/projects/project-layout-admission.js';
import { withPersonalLayoutOperation } from './personal-layout-operation.js';
import { PLUGIN_PANE_APP_CONFIG_KEY } from './plugin-pane-app-boards.js';

/**
 * The exact storage surface this service reads — narrower than
 * `IStorageAdapter` so a second reader of owner-scoped layout storage has to
 * declare what it touches. `FileStorageAdapter` satisfies it structurally.
 */
export interface OwnedLayoutStore {
  listOwnedLayouts(owner: LayoutOwner): LayoutMetadata[];
  getOwnedLayout(owner: LayoutOwner, layoutSlug: string): LayoutConfig;
  /**
   * Write one Layout under an owner that does not yet hold that slug.
   *
   * Promote (#2062) is the only caller, and it is the only method here that
   * is ever handed a PROJECT owner: the adapter routes that case into the
   * project transaction (`createLayout` → `projectRevision(slug)`), so a
   * promoted Board is published by the same writer and under the same project
   * lock as every layout the project route creates.
   *
   * CORRECTED (#2062 review BLOCKING-2). This used to add "and the same
   * agent-reference integrity", which the writer does not supply: it checks
   * fingerprints and slug occupancy, and nothing else. A Board carrying
   * `config.availableAgents: ['ghost-agent']` reached disk through here while
   * the project's own route answered 400 for the identical body. The
   * integrity check now runs in `promote`, through the same
   * `admitProjectLayoutWrite` the project route calls — so the equality is
   * real, and it is the CALLER's doing, not this writer's.
   */
  createOwnedLayout(owner: LayoutOwner, config: LayoutConfig): Promise<void>;
  /**
   * The destination project's own record, for the admission promote must pass
   * before publishing into it (#2062 review BLOCKING-2). Declared HERE rather
   * than read through a second adapter reference so this interface still says
   * everything the service touches. Throws `FileStorageNotFoundError` for an
   * unknown slug, which is the project routes' own 404 and is why promote can
   * enforce "the destination exists" without a second existence check.
   */
  getProject(projectSlug: string): ProjectConfig;
  deleteOwnedLayout(owner: LayoutOwner, layoutSlug: string): Promise<void>;
  mutateOwnedLayout(
    owner: LayoutOwner,
    layoutSlug: string,
    update: (current: LayoutConfig | undefined) => LayoutConfig,
  ): Promise<LayoutConfig>;
  /** #5463: the order a person put their apps in. Absent: listed by slug. */
  readOwnedLayoutOrder?(owner: LayoutOwner): string[];
  writeOwnedLayoutOrder?(
    owner: LayoutOwner,
    slugs: readonly string[],
  ): Promise<void>;
}

/**
 * Narrows a storage adapter to the owner-scoped surface, or refuses.
 *
 * `IStorageAdapter` declares these four methods OPTIONAL (#2060), so a cast
 * would assert at compile time something only one implementation actually
 * provides, and the route would throw `is not a function` on the first
 * request instead. This checks, and an adapter that cannot serve the personal
 * scope fails at composition — where an operator can read the reason — rather
 * than at the first Board a person opens.
 */
export function ownedLayoutStore(adapter: {
  listOwnedLayouts?: unknown;
  getOwnedLayout?: unknown;
  createOwnedLayout?: unknown;
  deleteOwnedLayout?: unknown;
  mutateOwnedLayout?: unknown;
  getProject?: unknown;
}): OwnedLayoutStore {
  const missing = (
    [
      'listOwnedLayouts',
      'getOwnedLayout',
      'createOwnedLayout',
      'deleteOwnedLayout',
      'mutateOwnedLayout',
      'getProject',
    ] as const
  ).filter((method) => typeof adapter[method] !== 'function');
  if (missing.length > 0) {
    throw new TypeError(
      `storage adapter cannot serve personal-scope layouts: missing ${missing.join(', ')}`,
    );
  }
  return adapter as OwnedLayoutStore;
}

/**
 * A promote the destination project's own admission refuses (#2062 review
 * BLOCKING-2).
 *
 * Carries the exact 400 body `POST /api/projects/:slug/layouts` would have
 * answered, so the route forwards it rather than composing a second wording
 * for the same refusal.
 */
export class ProjectLayoutRefusedError extends Error {
  constructor(readonly body: ProjectLayoutRefusalBody) {
    super(body.error);
    this.name = 'ProjectLayoutRefusedError';
  }
}

/** Reserved dashboard fields are authored through the revisioned Board boundary. */
export class PersonalBoardMoveConflict extends Error {
  constructor(
    message = 'The personal Board and Project copy have changed since the move began. Both copies were retained. Inspect them before moving again.',
  ) {
    super(message);
  }
}

export class PersonalBoardAuthoringRequired extends Error {
  constructor() {
    super('Use the Board editor or proposal API to author a dashboard.');
  }
}

/** A Board the caller asked to create under a slug it already owns. */
/** #5463: an order that names an app twice, or one the person does not hold. */
export class PersonalLayoutOrderError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PersonalLayoutOrderError';
  }
}

/** Items in `order`'s order, then the rest in their own order. */
function orderBySlugs(
  items: LayoutMetadata[],
  order: readonly string[],
): LayoutMetadata[] {
  const rank = new Map(order.map((slug, index) => [slug, index]));
  return items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => {
      const ra = rank.get(a.item.slug) ?? order.length + a.index;
      const rb = rank.get(b.item.slug) ?? order.length + b.index;
      return ra - rb;
    })
    .map(({ item }) => item);
}

export class PersonalLayoutConflictError extends Error {
  readonly code = 'PERSONAL_LAYOUT_EXISTS';
  constructor(layoutSlug: string) {
    super(`A Board named '${layoutSlug}' already exists.`);
    this.name = 'PersonalLayoutConflictError';
  }
}

/** The fields a caller may supply when creating or renaming a Board. */
export interface PersonalLayoutInput {
  readonly subject?: LayoutSubject;
  readonly slug: string;
  readonly name: string;
  readonly type?: string;
  readonly icon?: string;
  readonly description?: string;
  readonly config?: Record<string, unknown>;
}

/** The subset of {@link PersonalLayoutInput} an update may change. */
export type PersonalLayoutPatch = Partial<Omit<PersonalLayoutInput, 'slug'>>;

/**
 * The owner a principal's own Boards are filed under. The ONE place a
 * `PrincipalRef` becomes a `LayoutOwner`, so no route builds the owner object
 * itself and no route can build one for somebody else while doing it.
 */
export function personalLayoutOwner(principal: PrincipalRef): LayoutOwner {
  return { kind: 'principal', principal };
}

export class PersonalLayoutService {
  readonly #store: OwnedLayoutStore;
  readonly #now: () => string;
  readonly #newId: () => string;
  readonly #listAgents: () => Promise<readonly AgentOwnershipRef[] | undefined>;
  readonly #resolveWorkspacePath?: (
    projectSlug: string,
    resourceId: string,
  ) => Promise<string | undefined>;

  constructor(
    store: OwnedLayoutStore,
    deps: {
      now?: () => string;
      newId: () => string;
      /**
       * The agents a promoted Board's references are checked against.
       *
       * REQUIRED, with no default — a composition that forgets it is a type
       * error rather than a promote that silently skips the check the
       * destination's own route applies. Resolving to `undefined` is still
       * allowed and still means "skip", because that is exactly what
       * `projects.ts`'s `readKnownAgents()` means; what is not allowed is a
       * caller that never had to think about it.
       */
      listAgents: () => Promise<readonly AgentOwnershipRef[] | undefined>;
      /** Resolves a coding layout's repo-scoped directory, as the project routes do. */
      resolveWorkspacePath?: (
        projectSlug: string,
        resourceId: string,
      ) => Promise<string | undefined>;
    },
  ) {
    this.#store = store;
    this.#now = deps.now ?? (() => new Date().toISOString());
    this.#newId = deps.newId;
    this.#listAgents = deps.listAgents;
    this.#resolveWorkspacePath = deps.resolveWorkspacePath;
  }

  create(
    owner: LayoutOwner,
    input: PersonalLayoutInput,
  ): Promise<LayoutConfig> {
    return withPersonalLayoutOperation(this.#store, owner, input.slug, () =>
      this.createExclusive(owner, input),
    );
  }
  update(
    owner: LayoutOwner,
    slug: string,
    patch: PersonalLayoutPatch,
  ): Promise<LayoutConfig | undefined> {
    return withPersonalLayoutOperation(this.#store, owner, slug, () =>
      this.updateExclusive(owner, slug, patch),
    );
  }
  promote(
    owner: LayoutOwner,
    slug: string,
    projectSlug: string,
  ): Promise<LayoutConfig | undefined> {
    return withPersonalLayoutOperation(this.#store, owner, slug, () =>
      this.promoteExclusive(owner, slug, projectSlug),
    );
  }
  remove(owner: LayoutOwner, slug: string): Promise<boolean> {
    return withPersonalLayoutOperation(this.#store, owner, slug, () =>
      this.removeExclusive(owner, slug),
    );
  }

  /** A copy has its own identity; only promotion removes a source. */
  clone(
    owner: LayoutOwner,
    source: LayoutConfig,
    input: { slug: string; name?: string; subject?: LayoutSubject },
  ): Promise<LayoutConfig> {
    return withPersonalLayoutOperation(this.#store, owner, input.slug, () =>
      this.#store.mutateOwnedLayout(owner, input.slug, (current) => {
        if (current) throw new PersonalLayoutConflictError(input.slug);
        const {
          projectSlug: _projectSlug,
          owner: _owner,
          subject: _subject,
          ...content
        } = source;
        const now = this.#now();
        const copy = structuredClone(content);
        // A copy is the person's own Board, not one Add to my apps made, so
        // removing the plugin never takes it away (#6086).
        delete copy.config[PLUGIN_PANE_APP_CONFIG_KEY];
        return {
          ...copy,
          owner,
          ...(input.subject ? { subject: input.subject } : {}),
          id: this.#newId(),
          slug: input.slug,
          name: input.name ?? source.name,
          createdAt: now,
          updatedAt: now,
        };
      }),
    );
  }

  /**
   * The owner's layouts: a person's in the order they put them (#5463), then
   * any they have not ordered, by slug.
   */
  list(owner: LayoutOwner): LayoutMetadata[] {
    const items = this.#store.listOwnedLayouts(owner);
    const order = this.#store.readOwnedLayoutOrder?.(owner) ?? [];
    if (order.length === 0) return items;
    return orderBySlugs(items, order);
  }

  /**
   * Stores the order a person put their apps in (#5463). Every slug must be
   * one the person holds, named once; the answer is the full list in its new
   * order, which puts any layout the request did not name after those it did.
   */
  async reorder(
    owner: LayoutOwner,
    slugs: readonly string[],
  ): Promise<LayoutMetadata[]> {
    const write = this.#store.writeOwnedLayoutOrder;
    if (owner.kind !== 'principal' || !write)
      throw new PersonalLayoutOrderError('Only a person orders their own apps');
    if (new Set(slugs).size !== slugs.length)
      throw new PersonalLayoutOrderError('An app is named twice');
    const held = new Set(
      this.#store.listOwnedLayouts(owner).map((item) => item.slug),
    );
    const unknown = slugs.find((slug) => !held.has(slug));
    if (unknown !== undefined)
      throw new PersonalLayoutOrderError(`No app named ${unknown}`);
    await write.call(this.#store, owner, slugs);
    return this.list(owner);
  }

  /**
   * The stored Board, or `undefined` when this owner has none under that slug.
   * A missing record is not an error here: the caller's response for "you have
   * no such Board" must not depend on why there is no record.
   */
  get(owner: LayoutOwner, layoutSlug: string): LayoutConfig | undefined {
    try {
      return this.#store.getOwnedLayout(owner, layoutSlug);
    } catch (error) {
      if (error instanceof FileStorageNotFoundError) return undefined;
      throw error;
    }
  }

  /**
   * Create, refusing a slug this owner already uses. The refusal is decided
   * inside the store's per-record lock, so two concurrent creates of the same
   * slug cannot both find it free.
   */
  private async createExclusive(
    owner: LayoutOwner,
    input: PersonalLayoutInput,
  ): Promise<LayoutConfig> {
    const now = this.#now();
    const id = this.#newId();
    return this.#store.mutateOwnedLayout(owner, input.slug, (current) => {
      if (current !== undefined) {
        throw new PersonalLayoutConflictError(input.slug);
      }
      return {
        // Ownership is ISSUED here from the owner the caller resolved, never
        // copied from anything a request supplied (#2060's rule for the
        // project routes, applied to the scope that has no path segment to
        // read it from).
        owner,
        ...(input.subject ? { subject: input.subject } : {}),
        id,
        slug: input.slug,
        type: input.type ?? 'custom',
        name: input.name,
        ...(input.icon === undefined ? {} : { icon: input.icon }),
        ...(input.description === undefined
          ? {}
          : { description: input.description }),
        config: input.config ?? {},
        createdAt: now,
        updatedAt: now,
      };
    });
  }

  /**
   * Apply a patch to an existing Board, or return `undefined` when this owner
   * has none under that slug. The read and the write happen in one serialized
   * transaction, so a concurrent update cannot be lost to a stale base.
   */
  private async updateExclusive(
    owner: LayoutOwner,
    layoutSlug: string,
    patch: PersonalLayoutPatch,
  ): Promise<LayoutConfig | undefined> {
    const now = this.#now();
    try {
      return await this.#store.mutateOwnedLayout(
        owner,
        layoutSlug,
        (current) => {
          if (current === undefined) {
            throw new FileStorageNotFoundError(
              `Layout '${layoutSlug}' not found`,
            );
          }
          if (
            patch.config &&
            (current.config.dashboard ||
              current.config.dashboardProposal ||
              'dashboard' in patch.config ||
              'dashboardProposal' in patch.config)
          )
            throw new PersonalBoardAuthoringRequired();
          // `current` is the store's defensive copy; spreading it rather than
          // assigning into it keeps that true for the store's own immutability
          // check on the way out.
          const updated = {
            ...current,
            ...definedFields(patch),
            updatedAt: now,
          };
          if (
            current.config.dashboard &&
            (patch.name !== undefined || patch.description !== undefined)
          ) {
            const dashboard = personalBoardDefinitionSchema.parse(
              current.config.dashboard,
            );
            updated.config = {
              ...updated.config,
              dashboard: {
                ...dashboard,
                name: patch.name ?? dashboard.name,
                description: patch.description ?? dashboard.description,
              },
            };
          }
          return updated;
        },
      );
    } catch (error) {
      if (error instanceof FileStorageNotFoundError) return undefined;
      throw error;
    }
  }

  /**
   * Move a Board into a project, where it becomes that project's Layout
   * (#2062; design decision D1's "a Board can be promoted").
   *
   * ## It is a MOVE, and the order is create-then-delete
   *
   * There is no atomic cross-root move in the storage adapter: the two roots
   * (`layouts/personal/<key>/` and `projects/<slug>/layouts/`) have different
   * locks and different publication paths, and a rename across them would
   * bypass the project transaction that every other project Layout is
   * written through. So the move is two writes, and the ORDER is the whole
   * decision:
   *
   * - **create-then-delete** (what this does) leaves BOTH copies if the
   *   process dies between them. The Board is visible in the project and
   *   still listed personally. Nothing is lost, and the duplicate is
   *   resolvable.
   * - **delete-then-create** would leave NEITHER: a crash after the delete
   *   destroys the only copy, and no later call can reconstruct it.
   *
   * A recoverable duplicate beats an unrecoverable loss, so the create goes
   * first. The window is real and is not papered over: between the two
   * writes the Board appears in `GET /api/me/layouts` AND in the project's
   * layout list.
   *
   * ## Closing the window
   *
   * The read side does NOT resolve it by preferring the project copy. Making
   * `list` prefer a project copy would mean reading every project's layout
   * directory on every personal list — and the whole point of the storage
   * split (#2060) is that a Board cannot appear in a project route, and a
   * project layout cannot appear in a personal one, by construction.
   * Repeating the move finds the project copy by its immutable ID, even if
   * it needed a different slug, and completes the delete if the copies agree.
   *
   * ## Id lineage
   *
   * The project Layout keeps the Board's `id` and `createdAt` verbatim — no
   * `promotedFrom` field. Layout ids are a record field, not a directory key
   * (`file-storage-adapter.ts` keys every root on the SLUG), so nothing
   * requires them to be unique per root and nothing has to be invented to
   * express the lineage. Carrying the same id IS the lineage; a second field
   * asserting it would be a label nothing derives. Only `updatedAt` moves,
   * because the record did.
   *
   * Returns `undefined` when this owner has no Board under that slug — the
   * same "there is no such Board" the other methods answer, for the same
   * reason.
   */
  private async promoteExclusive(
    owner: LayoutOwner,
    layoutSlug: string,
    projectSlug: string,
  ): Promise<LayoutConfig | undefined> {
    const board = this.get(owner, layoutSlug);
    if (board === undefined) return undefined;
    if (board.config.workReview !== undefined)
      throw new PersonalBoardMoveConflict(
        'A private work review cannot move to a Project.',
      );
    if (board.config.dashboardProposal !== undefined)
      throw new PersonalLayoutConflictError(
        'Apply or dismiss the Board proposal before moving it to a Project.',
      );
    const projectOwner: LayoutOwner = { kind: 'project', projectSlug };
    const project = this.#store.getProject(projectSlug);
    const layouts = this.#store.listOwnedLayouts(projectOwner);
    const copies = layouts.filter((layout) => layout.id === board.id);
    if (copies.length > 1)
      throw new PersonalBoardMoveConflict(
        'The Project has multiple copies of this Board. Inspect them before moving again.',
      );
    const publishedSlug = copies[0]?.slug;
    let destinationSlug = publishedSlug ?? layoutSlug;
    if (publishedSlug === undefined) {
      const occupied = new Set(
        layouts.map((layout) => layout.slug.toLowerCase()),
      );
      for (
        let suffix = 2;
        occupied.has(destinationSlug.toLowerCase());
        suffix += 1
      ) {
        destinationSlug = `${layoutSlug}-${suffix}`;
      }
    }
    // `owner` is DROPPED rather than set to a project owner: a project record
    // persists `projectSlug` and nothing else (`normalizeProjectLayoutRecord`),
    // so writing both would be the contradiction `layoutOwner` refuses.
    const { owner: _personalOwner, subject: _subject, ...withoutOwner } = board;
    const candidate: LayoutConfig = {
      ...withoutOwner,
      projectSlug,
      slug: destinationSlug,
      updatedAt: this.#now(),
    };

    // ADMISSION FIRST (#2062 review BLOCKING-2). The destination's own create
    // route refuses a layout naming an agent the project cannot reach, and a
    // coding layout carrying its own `config.workingDirectory`; promote used
    // to go straight to the storage writer, which checks only fingerprints and
    // slug occupancy, so it published records that route would have answered
    // 400 for. `admitProjectLayoutWrite` is the SAME function that route now
    // calls, so the equality is derived rather than asserted — and it runs
    // before any write, so a refused promote leaves the Board exactly where it
    // was.
    const admission = admitProjectLayoutWrite({
      project,
      layout: candidate,
      knownAgents: await this.#listAgents(),
      derivedWorkingDirectory: await deriveProjectLayoutWorkingDirectory({
        projectSlug,
        layout: candidate,
        projectWorkingDirectory: project.workingDirectory,
        resolveWorkspacePath: this.#resolveWorkspacePath,
      }),
    });
    if (!admission.ok) throw new ProjectLayoutRefusedError(admission.body);
    const promoted = admission.persisted;

    let published: LayoutConfig | undefined;
    if (publishedSlug !== undefined) {
      try {
        published = this.#store.getOwnedLayout(projectOwner, publishedSlug);
      } catch (error) {
        if (error instanceof FileStorageNotFoundError)
          throw new FileStorageConflictError(
            'The Project copy changed during the move.',
          );
        throw error;
      }
    } else {
      try {
        await this.#store.createOwnedLayout(projectOwner, promoted);
      } catch (error) {
        if (!(error instanceof FileStorageConflictError)) throw error;
        // An occupied address and a lost Project revision both return 409.
        // Only a matching published Board can complete the personal delete.
        try {
          published = this.#store.getOwnedLayout(projectOwner, destinationSlug);
        } catch (readError) {
          if (readError instanceof FileStorageNotFoundError) throw error;
          throw readError;
        }
        if (published.id !== board.id) throw error;
      }
    }
    if (published !== undefined) {
      const { updatedAt: _publishedTime, ...publishedContent } = published;
      const { updatedAt: _candidateTime, ...candidateContent } = promoted;
      if (!isDeepStrictEqual(publishedContent, candidateContent))
        throw new PersonalBoardMoveConflict();
    }
    await this.#completeMove(owner, layoutSlug);
    return published ?? promoted;
  }

  /**
   * The delete leg, after the project copy is published.
   *
   * A `FileStorageNotFoundError` here means the personal record is ALREADY
   * gone — a concurrent `DELETE /api/me/layouts/:slug`, or a promote that
   * raced past the serialization above from another process. The move is
   * complete either way: the project holds the Layout and the personal scope
   * does not. Letting that error out of `promote` handed it to the route's
   * catch, which maps `FileStorageNotFoundError` to 404 `Project not found` —
   * naming a project that plainly exists, since its copy was just written
   * (#2062 review MED-4; the same class fixed one line away in bc28143ff).
   *
   * Only absence is swallowed. Any other storage failure still throws,
   * because that one leaves a duplicate somebody has to know about.
   */
  async #completeMove(owner: LayoutOwner, layoutSlug: string): Promise<void> {
    try {
      await this.#store.deleteOwnedLayout(owner, layoutSlug);
    } catch (error) {
      if (error instanceof FileStorageNotFoundError) return;
      throw error;
    }
  }

  /** `false` when this owner has no Board under that slug. */
  private async removeExclusive(
    owner: LayoutOwner,
    layoutSlug: string,
  ): Promise<boolean> {
    try {
      await this.#store.deleteOwnedLayout(owner, layoutSlug);
      return true;
    } catch (error) {
      if (error instanceof FileStorageNotFoundError) return false;
      throw error;
    }
  }
}

/**
 * Drops keys the caller left out. A patch that omits `icon` must leave the
 * stored icon alone; spreading the raw patch would overwrite it with
 * `undefined` and the storage schema would then reject the record.
 */
function definedFields(patch: PersonalLayoutPatch): PersonalLayoutPatch {
  return Object.fromEntries(
    Object.entries(patch).filter(([, value]) => value !== undefined),
  );
}
