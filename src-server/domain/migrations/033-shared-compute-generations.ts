// Retain the generation even after deletion. Recreating the same slug or
// provider with identical configuration must not revive a queued request.
export const SHARED_COMPUTE_GENERATIONS_MIGRATION = `
CREATE TABLE IF NOT EXISTS shared_compute_generations (
  kind TEXT NOT NULL CHECK (kind IN ('agent', 'provider')),
  subject TEXT NOT NULL CHECK (length(subject) > 0),
  generation INTEGER NOT NULL CHECK (generation BETWEEN 1 AND 9007199254740991),
  token TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('writing', 'ready', 'deleted')),
  digest TEXT,
  CHECK ((state = 'ready' AND digest IS NOT NULL AND length(digest) = 64)
    OR (state <> 'ready' AND digest IS NULL)),
  PRIMARY KEY (kind, subject)
) STRICT, WITHOUT ROWID;
`;
