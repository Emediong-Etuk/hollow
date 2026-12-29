-- Hollow's own history. This database is backed up and drilled every night, and its backups may be public,
-- so nothing secret or personal belongs here: no visitor addresses, no keys, no customer data.
CREATE TABLE IF NOT EXISTS databases (
  id text PRIMARY KEY,
  label text NOT NULL,
  is_sample boolean NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS rule_sets (
  id serial PRIMARY KEY,
  database_id text NOT NULL REFERENCES databases(id),
  version integer NOT NULL,
  sha256 text NOT NULL UNIQUE,
  caught integer NOT NULL,
  valid integer NOT NULL,
  caught_by_rules integer NOT NULL,
  expectations jsonb NOT NULL,
  active boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS one_active_rule_set ON rule_sets(database_id) WHERE active;
CREATE TABLE IF NOT EXISTS rules (
  id serial PRIMARY KEY,
  rule_set_id integer NOT NULL REFERENCES rule_sets(id),
  position integer NOT NULL,
  rule_key text NOT NULL,
  title text NOT NULL,
  plain_english text NOT NULL,
  tables jsonb NOT NULL,
  sql text NOT NULL,
  severity text NOT NULL,
  reasoning text NOT NULL,
  proven boolean NOT NULL,
  caught integer NOT NULL
);
CREATE TABLE IF NOT EXISTS backups (
  id serial PRIMARY KEY,
  database_id text NOT NULL REFERENCES databases(id),
  source text NOT NULL,
  backup_time timestamptz NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  bytes integer,
  sha256 text,
  -- Counted when the backup was made. This is all the row-count check has to go on.
  row_counts jsonb,
  -- How to make the same file again (sample data), or the file itself (uploads). The file is cleared once its drill ends.
  recipe jsonb,
  content bytea
);
CREATE TABLE IF NOT EXISTS drills (
  id uuid PRIMARY KEY,
  kind text NOT NULL,
  database_id text NOT NULL REFERENCES databases(id),
  backup_id integer REFERENCES backups(id),
  rule_set_id integer REFERENCES rule_sets(id),
  triggered_by text NOT NULL,
  status text NOT NULL,
  verdict text,
  reasons jsonb,
  warnings jsonb,
  row_counts jsonb,
  row_count_check jsonb,
  repairs jsonb,
  summary jsonb,
  idempotency_key text UNIQUE,
  restarts integer NOT NULL DEFAULT 0,
  queued_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  finished_at timestamptz
);
CREATE INDEX IF NOT EXISTS drills_recent_idx ON drills(database_id, queued_at);
CREATE TABLE IF NOT EXISTS drill_steps (
  id serial PRIMARY KEY,
  drill_id uuid NOT NULL REFERENCES drills(id),
  -- 0 for the first run, 1 after one restart, and so on.
  run integer NOT NULL,
  name text NOT NULL,
  status text NOT NULL,
  started_at timestamptz NOT NULL,
  ms integer NOT NULL,
  summary text NOT NULL,
  detail jsonb
);
CREATE INDEX IF NOT EXISTS drill_steps_drill_idx ON drill_steps(drill_id);
CREATE TABLE IF NOT EXISTS rule_results (
  id serial PRIMARY KEY,
  drill_id uuid NOT NULL REFERENCES drills(id),
  check_key text NOT NULL,
  kind text NOT NULL,
  title text NOT NULL,
  outcome text NOT NULL,
  violations integer,
  failing_rows jsonb,
  detail text,
  ms integer
);
CREATE INDEX IF NOT EXISTS rule_results_drill_idx ON rule_results(drill_id);
CREATE TABLE IF NOT EXISTS sabotages (
  id serial PRIMARY KEY,
  drill_id uuid NOT NULL REFERENCES drills(id),
  sabotage_key text NOT NULL,
  round integer NOT NULL,
  operator text NOT NULL,
  spec jsonb NOT NULL,
  seed integer NOT NULL,
  description text NOT NULL,
  rows_changed integer NOT NULL,
  valid boolean NOT NULL,
  invalid_reason text,
  caught_by_rules jsonb NOT NULL,
  caught_by_builtins jsonb NOT NULL
);
CREATE INDEX IF NOT EXISTS sabotages_drill_idx ON sabotages(drill_id);
CREATE TABLE IF NOT EXISTS model_calls (
  id serial PRIMARY KEY,
  drill_id uuid NOT NULL REFERENCES drills(id),
  purpose text NOT NULL,
  prompt_hash text NOT NULL,
  target text NOT NULL,
  model text NOT NULL,
  attempt integer NOT NULL,
  status text NOT NULL,
  validated boolean NOT NULL,
  input_tokens integer,
  output_tokens integer,
  cost_usd numeric,
  ms integer NOT NULL,
  error text,
  response text,
  called_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS model_calls_lookup_idx ON model_calls(drill_id, prompt_hash);
