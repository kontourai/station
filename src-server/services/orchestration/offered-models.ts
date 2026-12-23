import type { RuntimeCatalogStatus } from '@kontourai/station-contracts/tool';
import { listNamesModel } from '@kontourai/station-shared/model-names';

/** A list this recent answers for every message, so none waits for its own read. */
const REUSE_MS = 30_000;
/** A read slower than this says nothing, and the message goes. */
const READ_DEADLINE_MS = 5_000;

type EngineCatalog = Pick<RuntimeCatalogStatus, 'source' | 'models'> & {
  truncated?: boolean;
};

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
  let latest:
    | { at: number; read: ReturnType<typeof readCatalogs> }
    | undefined;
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
