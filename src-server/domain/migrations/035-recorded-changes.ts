/**
 * Who changed a Task or a Project, what and when.
 *
 * - `recorded_changes`: one row per event of a change, only ever added. A
 *   change begins as `begun`, before the Task file is written, and ends with a
 *   row of its own: `done`, or `not_done` when the file never got it.
 *   `restored` and `gap` say that a backup came back: `state_of` is the change
 *   the Task then stood at. A chain is one Task, or one Project.
 *   The state before and after, and the agent the Task then has, stand in the
 *   row itself: how long a Task was where is known without any text.
 *   `text_removed` says who took the old and new text of a change away.
 * - `recorded_change_texts` and `recorded_change_names`: the old and new
 *   values, and what people were called then. They stand beside the row, so
 *   they can go without changing it.
 * - `recorded_change_devices`: the paired device a person's change came from.
 *   Beside the row for the same reason. Nothing answers with it.
 * - `recorded_people`: which signed-in id a number stands for. A row above
 *   holds only the number: an id can be a person's login, and the row stays.
 *   This table never leaves the Station.
 */
export const RECORDED_CHANGES_MIGRATION = `
CREATE TABLE IF NOT EXISTS recorded_people (
  number TEXT PRIMARY KEY,
  principal_id TEXT NOT NULL UNIQUE,
  -- For a device: its person, once Station knows them. This table may change.
  belongs_to TEXT,
  -- Their names were taken away. The number stays theirs.
  forgotten_at TEXT,
  first_seen TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS recorded_changes (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  change_id TEXT NOT NULL CHECK (length(change_id) BETWEEN 1 AND 128),
  event TEXT NOT NULL CHECK (event IN ('begun', 'done', 'not_done', 'restored', 'gap', 'text_removed')),
  chain TEXT NOT NULL,
  station_id TEXT NOT NULL CHECK (length(station_id) BETWEEN 1 AND 256),
  project_id TEXT NOT NULL,
  task_id TEXT,
  task_created_at TEXT,
  -- When it happened, and when it reached this table.
  at TEXT NOT NULL,
  recorded_at TEXT NOT NULL,
  what TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(what)),
  state_of TEXT,
  status_before TEXT,
  status_after TEXT,
  held_by_agent TEXT,
  author_kind TEXT CHECK (author_kind IN ('person', 'agent', 'automation', 'station', 'not_recorded')),
  person TEXT,
  agent TEXT,
  session_id TEXT,
  turn_id TEXT,
  -- The tool call's credential could have been copied: the Session is what it
  -- names, not what Station confirmed.
  credential TEXT CHECK (credential IS NULL OR credential = 'unverified'),
  owner TEXT,
  acting_for TEXT,
  automation TEXT,
  reason TEXT,
  about_person TEXT,
  about_invitation TEXT,
  approval TEXT CHECK (approval IS NULL OR json_valid(approval)),
  UNIQUE (change_id, event),
  CHECK ((task_id IS NULL) = (task_created_at IS NULL)),
  CHECK (event NOT IN ('restored', 'gap') OR author_kind = 'station'),
  -- A change that began says who. Its ending points to it by the same number.
  CHECK (event <> 'begun' OR author_kind IS NOT NULL)
) STRICT;
CREATE INDEX IF NOT EXISTS idx_recorded_changes_chain
  ON recorded_changes(chain, seq);
CREATE INDEX IF NOT EXISTS idx_recorded_changes_status
  ON recorded_changes(chain, seq) WHERE status_after IS NOT NULL;
-- INSERT OR REPLACE would take the old row out without the DELETE trigger.
CREATE TRIGGER IF NOT EXISTS recorded_changes_no_replace
BEFORE INSERT ON recorded_changes
WHEN EXISTS (SELECT 1 FROM recorded_changes
  WHERE (change_id = NEW.change_id AND event = NEW.event) OR seq = NEW.seq)
BEGIN
  SELECT RAISE(ABORT, 'recorded changes are only ever added');
END;
CREATE TRIGGER IF NOT EXISTS recorded_changes_no_update
BEFORE UPDATE ON recorded_changes
BEGIN
  SELECT RAISE(ABORT, 'recorded changes are only ever added');
END;
-- A deleted Task or Project takes its whole history along. Named here for that
-- one save only; nothing else can remove an entry.
CREATE TABLE IF NOT EXISTS recorded_histories_going (
  chain TEXT PRIMARY KEY
) STRICT;
CREATE TRIGGER IF NOT EXISTS recorded_changes_no_delete
BEFORE DELETE ON recorded_changes
WHEN OLD.chain NOT IN (SELECT chain FROM recorded_histories_going)
BEGIN
  SELECT RAISE(ABORT, 'recorded changes are only ever added');
END;

CREATE TABLE IF NOT EXISTS recorded_change_texts (
  -- In the order they were noted. One save can link two things of a kind.
  position INTEGER PRIMARY KEY,
  change_id TEXT NOT NULL,
  field TEXT NOT NULL,
  before TEXT,
  after TEXT,
  removed INTEGER NOT NULL DEFAULT 0 CHECK (removed IN (0, 1)),
  CHECK (removed = 0 OR (before IS NULL AND after IS NULL))
) STRICT;
CREATE INDEX IF NOT EXISTS idx_recorded_change_texts_change
  ON recorded_change_texts(change_id);
-- Up to which entry an agent has been given the Plan. What it read stays in the
-- history: a change after that is a line of its own.
CREATE TABLE IF NOT EXISTS recorded_plans_given (
  chain TEXT PRIMARY KEY,
  through_seq INTEGER NOT NULL
) STRICT;
-- By entry, not by change: who took a text away has a device of their own.
CREATE TABLE IF NOT EXISTS recorded_change_devices (
  seq INTEGER PRIMARY KEY,
  device_id TEXT NOT NULL CHECK (length(device_id) BETWEEN 1 AND 256)
) STRICT;
CREATE TABLE IF NOT EXISTS recorded_change_names (
  change_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('person', 'agent', 'owner', 'acting_for', 'automation', 'about')),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 512),
  PRIMARY KEY (change_id, role)
) STRICT;
`;
