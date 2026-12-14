import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { SqliteDatabase } from '../../services/orchestration/sqlite-database.js';

type UpgradeConnection = Pick<DatabaseSync, 'exec' | 'isTransaction'> & {
  prepare(
    sql: string,
  ): ReturnType<SqliteDatabase['prepare']> & { readonly sourceSQL: string };
};

export interface SqliteUpgrade {
  readonly version: number;
  readonly name: string;
  readonly statements: readonly string[];
}

function compile(upgrades: readonly SqliteUpgrade[]) {
  const names = new Set<string>();
  return upgrades.map(({ version, name, statements }, index) => {
    if (
      version !== index + 1 ||
      !/^[a-z][a-z0-9-]*$/.test(name) ||
      names.has(name) ||
      statements.length === 0
    )
      throw new Error(`Invalid SQLite upgrade at version ${index + 1}`);
    names.add(name);
    const sql = statements.map((statement) =>
      statement.replaceAll('\r\n', '\n').trim(),
    );
    // The runner owns transaction control. Reject PRAGMAs and ATTACH too.
    for (const statement of sql)
      if (
        !/^(?:CREATE|ALTER|DROP|INSERT|UPDATE|DELETE|REPLACE)\s/i.test(
          statement,
        ) ||
        statement.includes('\0')
      )
        throw new Error(`Unsupported statement in SQLite upgrade ${name}`);
    const digest = createHash('sha256')
      .update(JSON.stringify(sql))
      .digest('hex');
    return { version, name, sql, digest };
  });
}

/**
 * One ordered history per SQLite file. Acquire the writer before inspecting
 * history so another opener cannot apply a step between lookup and execution.
 * Only bounded, transactional schema/data changes belong here.
 */
export function upgradeSqlite(
  db: UpgradeConnection,
  upgrades: readonly SqliteUpgrade[],
  bootstrap: () => void,
): void {
  const plan = compile(upgrades);
  if (db.isTransaction)
    throw new Error('SQLite upgrades require a dedicated writer transaction');
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS station_schema_upgrades (
      version INTEGER PRIMARY KEY CHECK (version > 0),
      name TEXT NOT NULL UNIQUE,
      digest TEXT NOT NULL,
      applied_at TEXT NOT NULL
    ) STRICT`);
    const applied = db
      .prepare(
        'SELECT version, name, digest FROM station_schema_upgrades ORDER BY version',
      )
      .all();
    for (const [index, row] of applied.entries()) {
      const step = plan[index];
      if (
        !step ||
        row.version !== step.version ||
        row.name !== step.name ||
        row.digest !== step.digest
      )
        throw new Error(
          `Incompatible SQLite upgrade history at version ${index + 1}. Use a compatible Station build or restore a verified backup.`,
        );
    }
    // Existing installations already have some or all of the original schema.
    // Never run even the legacy CREATEs on an unknown future database.
    bootstrap();
    for (const step of plan.slice(applied.length)) {
      try {
        for (const sql of step.sql) {
          const statement = db.prepare(sql);
          if (statement.sourceSQL !== sql)
            throw new Error('Expected exactly one SQL statement per entry');
          statement.run();
        }
        db.prepare(
          'INSERT INTO station_schema_upgrades(version, name, digest, applied_at) VALUES (?, ?, ?, ?)',
        ).run(step.version, step.name, step.digest, new Date().toISOString());
      } catch (cause) {
        throw new Error(
          `SQLite upgrade ${step.version} (${step.name}) failed`,
          { cause },
        );
      }
    }
    db.exec('COMMIT');
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
}
