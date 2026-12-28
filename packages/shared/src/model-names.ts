import { KNOWN_FAMILY } from '@kontourai/station-shared/model-label';

/** Claude's short names. Each stands for whichever version is current. */
const CLAUDE_SHORT_NAMES = new Set(['opus', 'sonnet', 'haiku', 'fable']);

/**
 * A model name as its words and its version, without what only says where or
 * how it runs: a route or vendor before it, a context size, a tag, a date.
 */
function readModelName(
  id: string,
): { words: string; version: string[] } | undefined {
  let name = id.trim().toLowerCase().split('/').pop() ?? '';
  name = name
    .replace(/\[1m\]$/, '')
    .replace(/^(?:[a-z]+\.)?anthropic\./, '')
    .replace(/:.*$/, '')
    .replace(/-v\d+$/, '')
    .replace(/[-@](?:\d{8}|\d{4}-\d{2}-\d{2})$/, '')
    .replace(/-latest$/, '')
    .replace(/\./g, '-');
  if (CLAUDE_SHORT_NAMES.has(name)) name = `claude-${name}`;
  if (!KNOWN_FAMILY.test(name)) return undefined;
  const parts = name.split('-');
  return {
    words: parts.filter((part) => !/^\d+$/.test(part)).join('-'),
    version: parts.filter((part) => /^\d+$/.test(part)),
  };
}

/** Whether two names are surely one model: equal, or a short and a full name. */
export function nameOneModel(one: string, other: string): boolean {
  if (one === other) return true;
  if (!readModelName(one) || !readModelName(other)) return false;
  return (
    !answeredByAnotherModel(one, other) || !answeredByAnotherModel(other, one)
  );
}

/**
 * Whether `answered` is clearly another model than `asked`. A short name and
 * its full name are the same model, and so are two spellings of one name.
 * Anything Station cannot read as a model's name is not a difference: a
 * wrong claim is worse than none.
 */
export function answeredByAnotherModel(
  asked: string,
  answered: string,
): boolean {
  const from = readModelName(asked);
  const to = readModelName(answered);
  if (!from || !to) return false;
  // "opus" is any Opus.
  const family = from.words.split('-')[1];
  if (
    from.version.length === 0 &&
    family !== undefined &&
    CLAUDE_SHORT_NAMES.has(family)
  )
    return !to.words.split('-').includes(family);
  if (from.words !== to.words) return true;
  // "claude-opus-5" may be "claude-opus-5-6"; the other way round it is not.
  return (
    to.version.length > 0 &&
    from.version.some((part, index) => part !== to.version[index])
  );
}

/**
 * Whether a model list has `name`, under that name or another of the same
 * model. A short name counts as what it stands for today, when the list says.
 */
export function listNamesModel(
  models: readonly {
    id: string;
    originalId?: string;
    resolvedModel?: string;
  }[],
  name: string,
): boolean {
  return models.some(
    (model) =>
      model.id === name ||
      (model.resolvedModel
        ? [model.resolvedModel]
        : [model.id, model.originalId]
      ).some((other) => other && nameOneModel(name, other)),
  );
}

/**
 * The model closest to one that is gone: the longest shared beginning of
 * their names ("claude-opus-4-1", "claude-opus-5-6"). The first of equals, so
 * the engine's own order decides between them.
 */
export function nearestModel<Model extends { id: string }>(
  models: readonly Model[],
  gone: string,
): Model | undefined {
  const shared = (id: string) => {
    let length = 0;
    while (length < id.length && id[length] === gone[length]) length += 1;
    return length;
  };
  return models.reduce<Model | undefined>(
    (best, model) =>
      best && shared(best.id) >= shared(model.id) ? best : model,
    undefined,
  );
}
