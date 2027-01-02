/**
 * The record of who changed a Task or a Project (migration 035). Rows are only
 * ever added; this module owns their order and what a restart makes of a change
 * that was cut off.
 *
 * A Task lives in a file and its record here, so one save cannot cover both:
 *
 *  1. `begin` saves what is about to change, and by whom.
 *  2. The file is written, with the number of each Task's last change.
 *  3. `finish` adds `done`; `abandon` adds `not_done` when step 2 failed.
 *
 * `settle` compares the numbers in the file with the record, and ends whatever
 * a stop of Station left open. All of it runs under the Task file's lock.
 */
import { randomUUID } from 'node:crypto';
import type {
  ChangeAuthor,
  ChangePerson,
} from '../projects/task-change-author.js';
import type { SqliteDatabase } from './sqlite-database.js';

export interface ChangedTask {
  readonly id: string;
  readonly createdAt: string;
}

/** What people write themselves. The rest is chosen from a list: "normal". */
const TYPED: ReadonlySet<string> = new Set(['title', 'description', 'plan']);

export interface ChangeText {
  readonly field: string;
  readonly before?: string;
  readonly after?: string;
  /** Somebody took it away. The line of the change stays. */
  readonly removed?: true;
}

export interface ChangeDraft {
  readonly projectId: string;
  /** Left out for a change to the Project itself. */
  readonly task?: ChangedTask;
  readonly texts: readonly ChangeText[];
  readonly author: ChangeAuthor;
  /** Set only when the state changed. A new Task has no state before. */
  readonly status?: { readonly before?: string; readonly after: string };
  /** The agent that has the Task after this change. */
  readonly heldByAgent?: string;
}

/** A change another store saved together with this entry (Project access). */
export interface FinishedChange extends ChangeDraft {
  /** Its own number. Sent a second time, it is already there. */
  readonly id: string;
  /** When it changed, not when it is handed over. */
  readonly at: string;
  readonly aboutPerson?: ChangePerson;
  /** An invitation nobody has accepted names no person yet. */
  readonly aboutInvitation?: string;
}

/** Where a change to a Task belongs in the record. */
export interface RecordedPlace {
  readonly stationId: string;
  readonly projectId: string;
  readonly task: ChangedTask;
}

export interface PlanChange extends Omit<RecordedPlace, 'stationId'> {
  readonly author: ChangeAuthor;
  readonly before: string;
  readonly after: string;
  /** Station wrote it into an empty Plan, usually while making the Task. */
  readonly seeded?: boolean;
}

/** Which change each Task stood at when its file was last saved. */
export interface TaskChangeMark {
  readonly task: ChangedTask;
  /** Unknown for a Task that is gone. */
  readonly projectId?: string;
  readonly changeId?: string;
}

export interface RecordedChange {
  readonly seq: number;
  readonly id: string;
  readonly event:
    | 'begun'
    | 'done'
    | 'not_done'
    | 'restored'
    | 'gap'
    | 'text_removed';
  readonly projectId: string;
  readonly task?: ChangedTask;
  readonly at: string;
  readonly recordedAt: string;
  readonly what: readonly string[];
  readonly stateOf?: string;
  readonly statusBefore?: string;
  readonly statusAfter?: string;
  readonly heldByAgent?: string;
  readonly authorKind?: ChangeAuthor['kind'];
  /** Numbers from the list of people, never a sign-in id. */
  readonly person?: string;
  readonly agent?: string;
  readonly sessionId?: string;
  readonly turnId?: string;
  readonly credential?: 'unverified';
  readonly owner?: string;
  readonly actingFor?: string;
  readonly automation?: string;
  readonly reason?: string;
  readonly aboutPerson?: string;
  readonly aboutInvitation?: string;
}

export interface HistoryRow extends RecordedChange {
  /** Neither saved nor not saved: Station stopped, and has not looked yet. */
  readonly open: boolean;
  readonly textsRemoved?: RecordedChange;
}

export interface RecordedChangesStore {
  /**
   * Only for Tasks: their file can be asked later what it got. Another store
   * saves its change and a finished entry together, and calls `add`.
   */
  begin(
    stationId: string,
    drafts: readonly (ChangeDraft & { readonly task: ChangedTask })[],
  ): readonly string[];
  finish(ids: readonly string[]): void;
  abandon(ids: readonly string[]): void;
  add(stationId: string, change: FinishedChange): 'recorded' | 'already_there';
  /**
   * The Plan is saved while somebody writes, so one line covers half an hour of
   * one person's changes, until something else happens to the Task. Runs inside
   * the save of the Plan itself: neither can exist without the other.
   */
  planChanged(stationId: string, change: PlanChange): void;
  /**
   * An agent was given the Plan as it stands. The line of the last change ends
   * here, so what the agent read cannot disappear from it.
   */
  planGiven(task: ChangedTask): void;
  settle(stationId: string, marks: readonly TaskChangeMark[]): void;
  /**
   * Oldest first, in the order they arrived: the last `limit` entries, or
   * those before `before`. A long history never has to be read whole.
   */
  chain(
    of: { task: ChangedTask } | { projectId: string },
    page?: { readonly limit?: number; readonly before?: number },
  ): RecordedChange[];
  /** Only the changes of the Task's state, oldest first. */
  states(task: ChangedTask): RecordedChange[];
  /** What happened, newest first: one row for each change, without its ending. */
  history(
    task: ChangedTask,
    page: { readonly limit: number; readonly before?: number },
  ): { rows: HistoryRow[]; total: number; begins: boolean };
  /** The number of a signed-in id that appeared here before. */
  person(principalId: string): string | undefined;
  /** False once their names were taken away, or the number itself. */
  knows(person: string): boolean;
  texts(id: string): ChangeText[];
  /**
   * Takes the old and new text of one change away for good, and the same text
   * wherever else it stands in this Task's history, in any field people write
   * in: what one change wrote is what the next one replaced, or what somebody
   * copied. `false` when that change is not this Task's.
   */
  removeTexts(id: string, task: ChangedTask, author: ChangeAuthor): boolean;
  names(id: string): Readonly<Record<string, string>>;
  /** Whether a review keeps a version of this Task's Plan. */
  planKeptForReview(task: ChangedTask): boolean;
  /**
   * Takes away, for good, what identifies a person or describes a Task. A
   * person's names go, and from which devices they worked; with `number` also what says whose number it is, so
   * nobody can be told from it any more; the entries stay. A Task goes with its
   * whole history, except who deleted it and when. A Project goes with its own;
   * its Tasks stay when it is deleted, and so do their histories.
   * Removing a person ends with this: a change recorded for them afterwards,
   * also that of their own leaving, says that they are here again.
   */
  forget(
    what:
      | { person: string; number?: boolean }
      | { task: ChangedTask }
      | { project: string },
  ): void;
  /** Takes away which changes came from this device: its record was deleted. */
  forgetDevice(id: string): void;
  /**
   * The same for every device that is not among `known`. Harmless to repeat, so
   * a start of Station finishes what was cut off.
   */
  keepDevices(known: readonly string[]): void;
}

type Row = Record<string, string | number | null>;

/** One answer's worth. More is read page by page. */
const MAX_PAGE = 500;

const PLAN_LINE_MS = 30 * 60_000;
/** A longer Plan is not kept twice for every half hour of work on it. */
const PLAN_TEXT_CHARS = 12_000;
/** The Plan a Task was made with is part of its making. */
const MAKING_MS = 60_000;

/** Rows of `r` that are a change of their own: no endings, and none that failed. */
const HAPPENED = `(r.event IN ('restored', 'gap')
  OR (r.event = 'done' AND r.author_kind IS NOT NULL)
  OR (r.event = 'begun' AND NOT EXISTS (SELECT 1 FROM recorded_changes AS f
    WHERE f.change_id = r.change_id AND f.event = 'not_done')))`;

const taskChain = (task: ChangedTask) => `task:${task.createdAt}:${task.id}`;
const projectChain = (projectId: string) => `project:${projectId}`;

export function createSqliteRecordedChangesStore(
  db: SqliteDatabase,
  now: () => number = Date.now,
): RecordedChangesStore {
  const instant = () => new Date(now()).toISOString();
  const inOneSave = <T>(write: () => T): T => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = write();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  };
  const insert = (row: Row) => {
    const columns = Object.keys(row).filter((key) => row[key] !== undefined);
    db.prepare(
      `INSERT INTO recorded_changes (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
    ).run(...columns.map((key) => row[key]));
  };
  /** After its entry, in the same save. */
  const saveDevice = (
    id: string,
    event: RecordedChange['event'],
    author: ChangeAuthor,
  ) => {
    if (author.kind === 'person' && author.cameFrom)
      db.prepare(
        `INSERT OR IGNORE INTO recorded_change_devices (seq, device_id)
         SELECT seq, ? FROM recorded_changes WHERE change_id = ? AND event = ?`,
      ).run(author.cameFrom, id, event);
  };

  /** Random, so that nobody can work out an id from it. */
  const numberOf = (principalId: string): string => {
    const known = db
      .prepare('SELECT number FROM recorded_people WHERE principal_id = ?')
      .get(principalId) as { number: string } | undefined;
    if (known) return known.number;
    const number = randomUUID();
    db.prepare(
      'INSERT INTO recorded_people (number, principal_id, first_seen) VALUES (?, ?, ?)',
    ).run(number, principalId, instant());
    return number;
  };
  /** Also learns whose a device is, whenever that becomes known. */
  const numberOfPerson = (who: ChangePerson): string => {
    const number = numberOf(who.id);
    if (who.askedForBy && who.askedForBy !== who.id)
      db.prepare(
        'UPDATE recorded_people SET belongs_to = ? WHERE number = ? AND belongs_to IS NULL',
      ).run(numberOf(who.askedForBy), number);
    if (who.device && who.device !== who.id)
      // Tied to them now, which says more than who once asked for it.
      db.prepare(
        'UPDATE recorded_people SET belongs_to = ? WHERE principal_id = ?',
      ).run(number, who.device);
    return number;
  };
  /** For what is taken away: the bytes leave the files, too. */
  const forGood = <T>(write: () => T): T => {
    // SQLite otherwise leaves them in the file until something else needs the
    // space. Only for this save: it slows every delete on the connection.
    const { secure_delete: usual } = db
      .prepare('PRAGMA secure_delete')
      .get() as { secure_delete: number };
    db.prepare('PRAGMA secure_delete = ON').all();
    let result: T;
    try {
      result = inOneSave(write);
    } finally {
      db.prepare(`PRAGMA secure_delete = ${Number(usual)}`).all();
    }
    // The write-ahead file holds them until it is emptied. Another reader can
    // hold that up; then the next checkpoint does it.
    db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').all();
    return result;
  };

  /** Usually there is nothing, and then no file has to be emptied. */
  const forgetDevices = (which: string, value: string) => {
    if (
      db
        .prepare(`SELECT 1 FROM recorded_change_devices WHERE ${which} LIMIT 1`)
        .get(value)
    )
      forGood(() => {
        db.prepare(`DELETE FROM recorded_change_devices WHERE ${which}`).run(
          value,
        );
      });
  };

  /** Without an `id` no names are saved: the change has its own already. */
  const describe = (id: string | null, author: ChangeAuthor): Row => {
    const names: [string, string | undefined][] = [];
    const person = (role: string, who: ChangePerson | undefined) => {
      if (!who) return null;
      names.push([role, who.name]);
      return numberOfPerson(who);
    };
    let row: Row = {};
    if (author.kind === 'person') {
      row = { person: person('person', author.person) };
      // They are here again. The names they had taken away stay away.
      db.prepare(
        'UPDATE recorded_people SET forgotten_at = NULL WHERE number = ? AND forgotten_at IS NOT NULL',
      ).run(row.person);
    } else if (author.kind === 'agent') {
      names.push(['agent', author.name]);
      row = {
        agent: author.agent ?? null,
        session_id: author.sessionId,
        turn_id: author.turnId ?? null,
        credential: author.unverified ? 'unverified' : null,
        owner: person('owner', author.owner),
        acting_for: person('acting_for', author.actingFor),
      };
    } else if (author.kind === 'automation') {
      names.push(['automation', author.name]);
      row = {
        automation: author.automation,
        owner: person('owner', author.owner),
      };
    } else row = { reason: author.reason };
    if (id) saveNames(id, names);
    return { author_kind: author.kind, ...row };
  };
  const saveNames = (
    id: string,
    names: readonly (readonly [string, string | undefined])[],
  ) => {
    for (const [role, name] of names)
      if (name?.trim())
        db.prepare(
          'INSERT INTO recorded_change_names (change_id, role, name) VALUES (?, ?, ?)',
        ).run(id, role, name.trim().slice(0, 512));
  };
  const saveTexts = (id: string, texts: readonly ChangeText[]) => {
    for (const { field, before, after } of texts)
      db.prepare(
        'INSERT INTO recorded_change_texts (change_id, field, before, after) VALUES (?, ?, ?, ?)',
      ).run(id, field, before ?? null, after ?? null);
  };
  const place = (
    stationId: string,
    { projectId, task }: Pick<ChangeDraft, 'projectId' | 'task'>,
  ): Row => ({
    chain: task ? taskChain(task) : projectChain(projectId),
    station_id: stationId,
    project_id: projectId,
    task_id: task?.id ?? null,
    task_created_at: task?.createdAt ?? null,
  });

  /** The ending repeats where it belongs, so a chain is read in one go. */
  const end = (id: string, event: 'done' | 'not_done') => {
    db.prepare(
      `INSERT INTO recorded_changes
         (change_id, event, chain, station_id, project_id, task_id, task_created_at, at, recorded_at)
       SELECT change_id, ?, chain, station_id, project_id, task_id, task_created_at, ?, ?
         FROM recorded_changes AS b WHERE change_id = ? AND event = 'begun'
          AND NOT EXISTS (SELECT 1 FROM recorded_changes AS e
            WHERE e.change_id = b.change_id AND e.event = ?)`,
    ).run(event, instant(), instant(), id, event);
  };

  const addFinished = (stationId: string, change: FinishedChange) => {
    insert({
      change_id: change.id,
      event: 'done',
      ...place(stationId, change),
      at: change.at,
      recorded_at: instant(),
      what: JSON.stringify(change.texts.map(({ field }) => field)),
      about_invitation: change.aboutInvitation ?? null,
      about_person: change.aboutPerson
        ? numberOfPerson(change.aboutPerson)
        : null,
      ...describe(change.id, change.author),
    });
    saveDevice(change.id, 'done', change.author);
    saveNames(change.id, [['about', change.aboutPerson?.name]]);
    saveTexts(change.id, change.texts);
  };

  // Every change up to here has an ending. A new process looks at all of them.
  let endedThrough = 0;
  let compared = false;

  const endOpenChanges = (marks: ReadonlyMap<string, TaskChangeMark>) => {
    const open = db
      .prepare(
        `SELECT seq, change_id, chain, state_of FROM recorded_changes AS b
          WHERE event = 'begun' AND seq > ?
            AND NOT EXISTS (SELECT 1 FROM recorded_changes AS e
              WHERE e.change_id = b.change_id AND e.event IN ('done', 'not_done'))
          ORDER BY seq`,
      )
      .all(endedThrough) as {
      seq: number;
      change_id: string;
      chain: string;
      state_of: string;
    }[];
    for (const change of open)
      end(
        change.change_id,
        marks.get(change.chain)?.changeId === change.state_of
          ? 'done'
          : 'not_done',
      );
  };

  /** A backup of the file or of this table came back: say so, invent nothing. */
  const compareStates = (
    stationId: string,
    marks: ReadonlyMap<string, TaskChangeMark>,
  ) => {
    const last = db
      .prepare(
        // A finished change from another store says nothing about the file.
        `SELECT chain, event, change_id, state_of, project_id, task_id, task_created_at
           FROM recorded_changes WHERE seq IN (
             SELECT MAX(seq) FROM recorded_changes
              WHERE task_id IS NOT NULL
                AND (event IN ('restored', 'gap') OR (event = 'done' AND author_kind IS NULL))
              GROUP BY chain)`,
      )
      .all() as {
      chain: string;
      event: string;
      change_id: string;
      state_of: string | null;
      project_id: string;
      task_id: string;
      task_created_at: string;
    }[];
    const note = (
      event: 'restored' | 'gap',
      where: Pick<ChangeDraft, 'projectId' | 'task'>,
      changeId: string | undefined,
    ) =>
      insert({
        change_id: randomUUID(),
        event,
        ...place(stationId, where),
        at: instant(),
        recorded_at: instant(),
        state_of: changeId ?? null,
        author_kind: 'station',
        reason: 'backup',
      });
    const recorded = (id: string) =>
      db
        .prepare('SELECT 1 FROM recorded_changes WHERE change_id = ? LIMIT 1')
        .get(id) !== undefined;
    const seen = new Set<string>();
    for (const row of last) {
      seen.add(row.chain);
      const mark = marks.get(row.chain);
      const stoodAt = row.event === 'done' ? row.change_id : row.state_of;
      const standsAt = mark?.changeId;
      if ((standsAt ?? null) === stoodAt) continue;
      note(
        standsAt && !recorded(standsAt) ? 'gap' : 'restored',
        {
          projectId: mark?.projectId ?? row.project_id,
          task: { id: row.task_id, createdAt: row.task_created_at },
        },
        standsAt,
      );
    }
    for (const [chain, mark] of marks)
      if (mark.changeId && !seen.has(chain))
        note(
          recorded(mark.changeId) ? 'restored' : 'gap',
          { projectId: mark.projectId ?? '', task: mark.task },
          mark.changeId,
        );
  };

  return {
    begin(stationId, drafts) {
      const ids = drafts.map(() => randomUUID());
      const lastOf = new Map(
        drafts.map((draft, index) => [taskChain(draft.task), ids[index]!]),
      );
      inOneSave(() => {
        const at = instant();
        for (const [index, draft] of drafts.entries()) {
          const id = ids[index]!;
          insert({
            change_id: id,
            event: 'begun',
            ...place(stationId, draft),
            at,
            recorded_at: at,
            what: JSON.stringify(draft.texts.map(({ field }) => field)),
            // The number the Task carries once this is saved.
            state_of: lastOf.get(taskChain(draft.task))!,
            status_before: draft.status?.before ?? null,
            status_after: draft.status?.after ?? null,
            held_by_agent: draft.heldByAgent ?? null,
            ...describe(id, draft.author),
          });
          saveDevice(id, 'begun', draft.author);
          saveTexts(id, draft.texts);
        }
      });
      return ids;
    },
    finish(ids) {
      inOneSave(() => {
        for (const id of ids) end(id, 'done');
      });
    },
    abandon(ids) {
      inOneSave(() => {
        for (const id of ids) end(id, 'not_done');
      });
    },
    add(stationId, change) {
      return inOneSave(() => {
        if (
          db
            .prepare(
              'SELECT 1 FROM recorded_changes WHERE change_id = ? LIMIT 1',
            )
            .get(change.id)
        )
          return 'already_there';
        addFinished(stationId, change);
        return 'recorded';
      });
    },
    planChanged(stationId, { projectId, task, author, before, after, seeded }) {
      const at = now();
      if (
        before === after ||
        (seeded && at - Date.parse(task.createdAt) < MAKING_MS)
      )
        return;
      const tooLong =
        before.length > PLAN_TEXT_CHARS || after.length > PLAN_TEXT_CHARS;
      const last = db
        .prepare(
          'SELECT * FROM recorded_changes WHERE chain = ? ORDER BY seq DESC LIMIT 1',
        )
        .get(taskChain(task)) as Row | undefined;
      if (
        last?.event === 'done' &&
        last.what === '["plan"]' &&
        last.author_kind === 'person' &&
        author.kind === 'person' &&
        last.person === numberOfPerson(author.person) &&
        // One line has one device.
        (
          db
            .prepare(
              'SELECT device_id FROM recorded_change_devices WHERE seq = ?',
            )
            .get(last.seq) as { device_id: string } | undefined
        )?.device_id === author.cameFrom &&
        !db
          .prepare(
            'SELECT 1 FROM recorded_plans_given WHERE chain = ? AND through_seq >= ?',
          )
          .get(taskChain(task), last.seq) &&
        at - Date.parse(String(last.at)) < PLAN_LINE_MS
      ) {
        // Too long once, and the text before it is gone: it stays that way.
        db.prepare(
          tooLong
            ? 'UPDATE recorded_change_texts SET before = NULL, after = NULL WHERE change_id = ?'
            : 'UPDATE recorded_change_texts SET after = ? WHERE change_id = ? AND after IS NOT NULL',
        ).run(...(tooLong ? [] : [after]), last.change_id);
        return;
      }
      addFinished(stationId, {
        id: randomUUID(),
        at: new Date(at).toISOString(),
        projectId,
        task,
        author,
        texts: [{ field: 'plan', ...(tooLong ? {} : { before, after }) }],
      });
    },
    planGiven(task) {
      db.prepare(
        `INSERT INTO recorded_plans_given (chain, through_seq)
         SELECT chain, MAX(seq) FROM recorded_changes WHERE chain = ? GROUP BY chain
         ON CONFLICT (chain) DO UPDATE SET through_seq = excluded.through_seq`,
      ).run(taskChain(task));
    },
    settle(stationId, marks) {
      const byChain = new Map(
        marks.map((mark) => [taskChain(mark.task), mark]),
      );
      inOneSave(() => {
        endOpenChanges(byChain);
        if (!compared) compareStates(stationId, byChain);
        const { seq } = db
          .prepare('SELECT COALESCE(MAX(seq), 0) AS seq FROM recorded_changes')
          .get() as { seq: number };
        endedThrough = seq;
      });
      compared = true;
    },
    chain(of, { limit = MAX_PAGE, before = Number.MAX_SAFE_INTEGER } = {}) {
      const rows = db
        .prepare(
          'SELECT * FROM recorded_changes WHERE chain = ? AND seq < ? ORDER BY seq DESC LIMIT ?',
        )
        .all(
          'task' in of ? taskChain(of.task) : projectChain(of.projectId),
          before,
          Math.min(limit, MAX_PAGE),
        ) as Row[];
      return rows.reverse().map(parse);
    },
    history(task, { limit, before = Number.MAX_SAFE_INTEGER }) {
      const chain = taskChain(task);
      const rows = db
        .prepare(
          `SELECT * FROM recorded_changes AS r WHERE chain = ? AND seq < ? AND ${HAPPENED} ORDER BY seq DESC LIMIT ?`,
        )
        .all(chain, before, Math.min(limit, MAX_PAGE)) as Row[];
      const counted = db
        .prepare(
          `SELECT COUNT(*) AS total, MIN(seq) AS first FROM recorded_changes AS r WHERE chain = ? AND ${HAPPENED}`,
        )
        .get(chain) as { total: number; first: number | null };
      const also = db.prepare(
        "SELECT * FROM recorded_changes WHERE change_id = ? AND event IN ('done', 'text_removed')",
      );
      const first =
        counted.first === null
          ? undefined
          : (db
              .prepare('SELECT what FROM recorded_changes WHERE seq = ?')
              .get(counted.first) as { what: string });
      return {
        total: counted.total,
        begins:
          !!first && (JSON.parse(first.what) as string[]).includes('created'),
        rows: rows.map((row) => {
          const change = parse(row);
          const others = (also.all(change.id) as Row[]).map(parse);
          const textsRemoved = others.find(
            ({ event }) => event === 'text_removed',
          );
          return {
            ...change,
            open:
              change.event === 'begun' &&
              !others.some(({ event }) => event === 'done'),
            ...(textsRemoved ? { textsRemoved } : {}),
          };
        }),
      };
    },
    person: (principalId) =>
      (
        db
          .prepare('SELECT number FROM recorded_people WHERE principal_id = ?')
          .get(principalId) as { number: string } | undefined
      )?.number,
    knows: (person) =>
      db
        .prepare(
          'SELECT 1 FROM recorded_people WHERE number = ? AND forgotten_at IS NULL',
        )
        .get(person) !== undefined,
    states: (task) =>
      (
        db
          .prepare(
            `SELECT * FROM recorded_changes AS r WHERE chain = ? AND status_after IS NOT NULL AND ${HAPPENED} ORDER BY seq`,
          )
          .all(taskChain(task)) as Row[]
      ).map(parse),
    removeTexts(id, task, author) {
      return forGood(() => {
        const inTask = `change_id IN (SELECT change_id FROM recorded_changes WHERE chain = ?)`;
        const chosen = db
          .prepare(
            `SELECT field, before, after FROM recorded_change_texts WHERE change_id = ? AND ${inTask}`,
          )
          .all(id, taskChain(task)) as {
          field: string;
          before: string | null;
          after: string | null;
        }[];
        if (chosen.length === 0) return false;
        // Whatever field it was copied into: somebody removes a password.
        const affected = new Map([[id, chosen.map(({ field }) => field)]]);
        for (const { field: from, before, after } of chosen)
          for (const text of TYPED.has(from) ? [before, after] : [])
            if (text)
              for (const { change_id, field } of db
                .prepare(
                  `SELECT change_id, field FROM recorded_change_texts WHERE (before = ? OR after = ?) AND field IN (${[...TYPED].map(() => '?').join(', ')}) AND ${inTask}`,
                )
                .all(text, text, ...TYPED, taskChain(task)) as {
                change_id: string;
                field: string;
              }[])
                affected.set(change_id, [
                  ...(affected.get(change_id) ?? []),
                  field,
                ]);
        for (const [change, fields] of affected) {
          const taken = db
            .prepare(
              `UPDATE recorded_change_texts SET before = NULL, after = NULL, removed = 1
                WHERE change_id = ? AND removed = 0 AND field IN (${fields.map(() => '?').join(', ')})`,
            )
            .run(change, ...fields) as { changes: number | bigint };
          if (Number(taken.changes) === 0) continue;
          const at = instant();
          const { author_kind, ...who } = describe(null, author);
          db.prepare(
            `INSERT INTO recorded_changes
               (change_id, event, chain, station_id, project_id, task_id, task_created_at, at, recorded_at, author_kind, ${Object.keys(who).join(', ')})
             SELECT change_id, 'text_removed', chain, station_id, project_id, task_id, task_created_at, ?, ?, ?, ${Object.keys(
               who,
             )
               .map(() => '?')
               .join(', ')}
               FROM recorded_changes AS b WHERE change_id = ? AND author_kind IS NOT NULL
                AND NOT EXISTS (SELECT 1 FROM recorded_changes AS e
                  WHERE e.change_id = b.change_id AND e.event = 'text_removed')
               ORDER BY seq LIMIT 1`,
          ).run(at, at, author_kind, ...Object.values(who), change);
          saveDevice(change, 'text_removed', author);
        }
        return true;
      });
    },
    forget(what) {
      forGood(() => {
        if (!('person' in what)) {
          const chain =
            'task' in what ? taskChain(what.task) : projectChain(what.project);
          // Who deleted a Task, and when: all that is left of it.
          const kept = `SELECT change_id FROM recorded_changes WHERE chain = ?
            AND EXISTS (SELECT 1 FROM json_each(what) WHERE value = 'deleted')`;
          const going = `SELECT change_id FROM recorded_changes WHERE chain = ?`;
          db.prepare(
            `DELETE FROM recorded_change_texts WHERE change_id IN (${going})`,
          ).run(chain);
          db.prepare(
            `DELETE FROM recorded_change_names WHERE change_id IN (${going})
               AND change_id NOT IN (${kept})`,
          ).run(chain, chain);
          db.prepare('DELETE FROM recorded_plans_given WHERE chain = ?').run(
            chain,
          );
          db.prepare(
            `DELETE FROM recorded_change_devices WHERE seq IN (
               SELECT seq FROM recorded_changes WHERE chain = ?)`,
          ).run(chain);
          db.prepare(
            'INSERT INTO recorded_histories_going (chain) VALUES (?)',
          ).run(chain);
          db.prepare(
            `DELETE FROM recorded_changes WHERE chain = ? AND change_id NOT IN (${kept})`,
          ).run(chain, chain);
          db.prepare('DELETE FROM recorded_histories_going').run();
          return;
        }
        const known = db
          .prepare('SELECT number FROM recorded_people WHERE principal_id = ?')
          .get(what.person) as { number: string } | undefined;
        if (!known) return;
        for (const [role, column] of [
          ['person', 'person'],
          ['owner', 'owner'],
          ['acting_for', 'acting_for'],
          ['about', 'about_person'],
        ])
          db.prepare(
            `DELETE FROM recorded_change_names WHERE role = ? AND change_id IN (
               SELECT change_id FROM recorded_changes WHERE ${column} = ?)`,
          ).run(role, known.number);
        // Also what a device of theirs did before Station knew whose it is.
        db.prepare(
          `DELETE FROM recorded_change_devices WHERE seq IN (
             SELECT seq FROM recorded_changes WHERE person IN (
               SELECT number FROM recorded_people WHERE number = ? OR belongs_to = ?))`,
        ).run(known.number, known.number);
        if (what.number)
          // Their devices too, which would lead back to them.
          db.prepare(
            'DELETE FROM recorded_people WHERE number = ? OR belongs_to = ?',
          ).run(known.number, known.number);
        else
          db.prepare(
            'UPDATE recorded_people SET forgotten_at = ? WHERE number = ?',
          ).run(instant(), known.number);
      });
    },
    forgetDevice: (id) => forgetDevices('device_id = ?', id),
    keepDevices: (known) =>
      forgetDevices(
        'device_id NOT IN (SELECT value FROM json_each(?))',
        JSON.stringify(known),
      ),
    planKeptForReview: (task) =>
      db
        .prepare(
          // An id can be used again: an older version is another Task's.
          'SELECT 1 FROM project_task_room_revision_evidence_heads WHERE task_id = ? AND updated_at >= ? LIMIT 1',
        )
        .get(task.id, task.createdAt) !== undefined,
    names: (id) =>
      Object.fromEntries(
        (
          db
            .prepare(
              'SELECT role, name FROM recorded_change_names WHERE change_id = ?',
            )
            .all(id) as { role: string; name: string }[]
        ).map(({ role, name }) => [role, name]),
      ),
    texts: (id) =>
      (
        db
          .prepare(
            'SELECT field, before, after, removed FROM recorded_change_texts WHERE change_id = ? ORDER BY position',
          )
          .all(id) as {
          field: string;
          before: string | null;
          after: string | null;
          removed: number;
        }[]
      ).map(({ field, before, after, removed }) => ({
        field,
        ...(removed ? { removed: true as const } : {}),
        ...(before === null ? {} : { before }),
        ...(after === null ? {} : { after }),
      })),
  };
}

const OPTIONAL = {
  state_of: 'stateOf',
  status_before: 'statusBefore',
  status_after: 'statusAfter',
  held_by_agent: 'heldByAgent',
  author_kind: 'authorKind',
  person: 'person',
  agent: 'agent',
  session_id: 'sessionId',
  turn_id: 'turnId',
  credential: 'credential',
  owner: 'owner',
  acting_for: 'actingFor',
  automation: 'automation',
  reason: 'reason',
  about_person: 'aboutPerson',
  about_invitation: 'aboutInvitation',
} as const;

function parse(row: Row): RecordedChange {
  return {
    seq: row.seq,
    id: row.change_id,
    event: row.event,
    projectId: row.project_id,
    ...(row.task_id === null
      ? {}
      : { task: { id: row.task_id, createdAt: row.task_created_at } }),
    at: row.at,
    recordedAt: row.recorded_at,
    what: JSON.parse(String(row.what)),
    ...Object.fromEntries(
      Object.entries(OPTIONAL)
        .filter(([column]) => row[column] !== null)
        .map(([column, name]) => [name, row[column]]),
    ),
  } as RecordedChange;
}
