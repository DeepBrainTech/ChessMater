BEGIN;
CREATE TABLE IF NOT EXISTS achievement_attempts (
  portal_user_id TEXT NOT NULL,
  attempt_id UUID NOT NULL,
  hint_scope_id UUID NOT NULL,
  level_index INT NOT NULL CHECK (level_index BETWEEN 1 AND 105),
  submitted_moves BIGINT NOT NULL DEFAULT 0 CHECK (submitted_moves >= 0),
  completion_moves INT,
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (portal_user_id, attempt_id)
);
CREATE TABLE IF NOT EXISTS achievement_hint_scopes (
  portal_user_id TEXT NOT NULL,
  hint_scope_id UUID NOT NULL,
  level_index INT NOT NULL CHECK (level_index BETWEEN 1 AND 105),
  PRIMARY KEY (portal_user_id, hint_scope_id)
);
CREATE TABLE IF NOT EXISTS user_level_achievements (
  portal_user_id TEXT NOT NULL,
  level_index INT NOT NULL CHECK (level_index BETWEEN 1 AND 105),
  record_achieved_at TIMESTAMPTZ,
  record_moves INT,
  no_hint_achieved_at TIMESTAMPTZ,
  PRIMARY KEY (portal_user_id, level_index)
);
CREATE TABLE IF NOT EXISTS user_achievement_totals (
  portal_user_id TEXT PRIMARY KEY,
  total_moves BIGINT NOT NULL DEFAULT 0 CHECK (total_moves >= 0)
);
CREATE TABLE IF NOT EXISTS achievement_unlocks (
  portal_user_id TEXT NOT NULL,
  achievement_group TEXT NOT NULL CHECK (achievement_group IN ('levels', 'records', 'noHints', 'moves')),
  tier INT NOT NULL CHECK (tier BETWEEN 0 AND 4),
  target INT NOT NULL,
  unlocked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  notified_at TIMESTAMPTZ,
  PRIMARY KEY (portal_user_id, achievement_group, tier)
);
CREATE INDEX IF NOT EXISTS achievement_unlocks_pending_idx ON achievement_unlocks (portal_user_id) WHERE notified_at IS NULL;
COMMIT;
