import type { RuntimeCatalogStatus } from '@kontourai/station-contracts/tool';
import { listNamesModel } from '@kontourai/station-shared/model-names';

/** A list this recent answers for every message, so none waits for its own read. */
const REUSE_MS = 30_000;
/** A read slower than this says nothing, and the message goes. */
const READ_DEADLINE_MS = 5_000;
/** For one that was silent before: its computer may just be waking up. */
const PATIENT_READ_DEADLINE_MS = 15_000;

type EngineCatalog = Pick<RuntimeCatalogStatus, 'source' | 'models'> & {
  truncated?: boolean;
};

interface ProviderCatalog {
  readonly source: string;
  readonly models: readonly { readonly id: string }[];
  readonly truncated?: boolean;
  /** An empty list says that the connection serves no model. */
  readonly emptyIsAnswer?: boolean;
  /** The connection's name, when nobody answers there. */
  readonly unreachable?: string;
}

/** Nobody answers where the model runs, so nothing can be sent there now. */
export interface UnreachableConnection {
  readonly unreachable: string;
}

/**
 * Whether an engine connection offers a model, by its own live and complete
 * list. Undefined when there is no such list: turned off, unreadable, shown
 * from an older or built-in copy, or cut short. None of those can show that a
 * model is gone.
 */
export function createOfferedModels({
  readCatalogs,
  now = Date.now,
}: {
  /** Every engine connection's catalog, by connection id. */
  readCatalogs(
    signal: AbortSignal,
  ): Promise<ReadonlyMap<string, EngineCatalog | undefined>>;
  now?: () => number;
}) {
  let latest: { at: number; read: ReturnType<typeof readCatalogs> } | undefined;
  return async (
    connectionId: string,
    model: string,
  ): Promise<boolean | undefined> => {
    if (!latest || now() - latest.at >= REUSE_MS) {
      const mine = {
        at: now(),
        read: readCatalogs(AbortSignal.timeout(READ_DEADLINE_MS)),
      };
      latest = mine;
      // A failed read is not an answer to reuse.
      mine.read.catch(() => {
        if (latest === mine) latest = undefined;
      });
    }
    const catalog = (await latest.read).get(connectionId);
    if (catalog?.source !== 'live' || catalog.truncated) return undefined;
    // An engine that lists nothing has not said what it offers.
    if (catalog.models.length === 0) return undefined;
    return listNamesModel(catalog.models, model);
  };
}

/**
 * The same question for Station's own agent, which runs on a provider
 * connection rather than an engine. Its route takes a model by its exact name
 * only, so the list is read that way here too.
 *
 * The list is one quick read, and only a read still under way is shared. A
 * finished one is never used again: a provider that stops in the middle of an
 * answer frees the next message at once, and even a second-old list would send
 * that message to nobody. No answer in time counts as nobody there; `patient`
 * gives one that was silent before longer to answer.
 */
export function createProviderOfferedModels({
  readCatalog,
}: {
  /** One provider connection's own list. */
  readCatalog(
    connectionId: string,
    timeoutMs: number,
  ): Promise<ProviderCatalog>;
}) {
  const underWay = new Map<string, Promise<ProviderCatalog>>();
  return async (
    connectionId: string,
    model: string,
    patient = false,
  ): Promise<boolean | UnreachableConnection | undefined> => {
    const key = JSON.stringify([connectionId, patient]);
    let read = underWay.get(key);
    if (!read) {
      read = readCatalog(
        connectionId,
        patient ? PATIENT_READ_DEADLINE_MS : READ_DEADLINE_MS,
      ).finally(() => underWay.delete(key));
      underWay.set(key, read);
    }
    const catalog = await read;
    if (catalog.unreachable) return { unreachable: catalog.unreachable };
    if (catalog.source !== 'live' || catalog.truncated) return undefined;
    if (catalog.models.length === 0 && !catalog.emptyIsAnswer) return undefined;
    return catalog.models.some(({ id }) => id === model.trim());
  };
}
