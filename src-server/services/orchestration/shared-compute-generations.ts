import { createHash, randomUUID } from 'node:crypto';
import type { SQLOutputValue } from 'node:sqlite';
import { canonicalJson } from '@kontourai/relay';
import type { SharedComputePublication } from '../../domain/shared-compute-publication.js';
import type { SharedComputeGeneration } from '../projects/task-room-shared-types.js';

interface GenerationDatabase {
  readonly isTransaction: boolean;
  prepare(sql: string): {
    get(
      ...values: (number | string | null)[]
    ): Record<string, SQLOutputValue> | undefined;
  };
}

function digest(value: object) {
  // Project through the same JSON representation that survives a restart.
  return createHash('sha256')
    .update(canonicalJson(JSON.parse(JSON.stringify(value))))
    .digest('hex');
}

/** SQLite statements here must commit independently of any caller. An
 * enclosing transaction could roll back invalidation after a file changed. */
export class SharedComputeGenerations implements SharedComputePublication {
  constructor(
    private readonly db: GenerationDatabase,
    private readonly epoch: () => string,
  ) {}

  private independent() {
    if (this.db.isTransaction)
      throw new Error('Shared configuration requires an independent commit.');
  }

  begin(kind: SharedComputeGeneration['kind'], id: string) {
    this.independent();
    const epoch = this.epoch();
    const token = randomUUID();
    const row = this.db
      .prepare(`
      INSERT INTO shared_compute_generations(kind, subject, generation, token, state)
      VALUES (?, ?, 1, ?, 'writing')
      ON CONFLICT (kind, subject) DO UPDATE SET
        generation = generation + 1, token = excluded.token, state = 'writing', digest = NULL
      RETURNING generation
    `)
      .get(kind, id, token);
    if (typeof row?.generation !== 'number')
      throw new Error('Shared configuration invalidation failed.');
    const generation = row.generation;
    return (committed: object | null) => {
      const value = committed === null ? null : digest(committed);
      this.independent();
      if (
        this.epoch() !== epoch ||
        !this.db
          .prepare(`
        UPDATE shared_compute_generations SET state = ?, digest = ?
        WHERE kind = ? AND subject = ? AND generation = ? AND token = ? AND state = 'writing'
        RETURNING generation
      `)
          .get(
            value === null ? 'deleted' : 'ready',
            value,
            kind,
            id,
            generation,
            token,
          )
      )
        throw new Error(
          'Shared configuration changed before publication completed.',
        );
    };
  }

  current(witness: SharedComputeGeneration): boolean {
    this.independent();
    return (
      this.epoch() === witness.epoch &&
      !!this.db
        .prepare(`
      SELECT 1 FROM shared_compute_generations
      WHERE kind = ? AND subject = ? AND generation = ? AND state = 'ready' AND digest = ?
    `)
        .get(witness.kind, witness.subject, witness.generation, witness.digest)
    );
  }

  capture(
    kind: SharedComputeGeneration['kind'],
    subject: string,
    config: object,
  ): SharedComputeGeneration | undefined {
    const expected = digest(config);
    this.independent();
    const epoch = this.epoch();
    const row = this.db
      .prepare(`
      SELECT generation FROM shared_compute_generations
      WHERE kind = ? AND subject = ? AND state = 'ready' AND digest = ?
    `)
      .get(kind, subject, expected);
    if (
      typeof row?.generation !== 'number' ||
      !Number.isSafeInteger(row.generation) ||
      row.generation < 1
    )
      return;
    return {
      epoch,
      kind,
      subject,
      generation: row.generation,
      digest: expected,
    };
  }
}
