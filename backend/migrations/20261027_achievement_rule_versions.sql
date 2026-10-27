BEGIN;
ALTER TABLE achievement_unlocks ADD COLUMN IF NOT EXISTS rule_version INT NOT NULL DEFAULT 1;
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'achievement_unlocks'::regclass AND contype = 'p'
      AND pg_get_constraintdef(oid) LIKE '%rule_version%'
  ) THEN
    ALTER TABLE achievement_unlocks DROP CONSTRAINT IF EXISTS achievement_unlocks_pkey;
    ALTER TABLE achievement_unlocks ADD PRIMARY KEY (portal_user_id, achievement_group, tier, rule_version);
  END IF;
END $$;
COMMIT;
