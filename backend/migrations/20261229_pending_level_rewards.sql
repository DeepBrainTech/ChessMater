BEGIN;
SET LOCAL lock_timeout = '5s';
CREATE TABLE IF NOT EXISTS public.pending_level_rewards (
  portal_user_id TEXT NOT NULL,
  level_index INT NOT NULL CHECK (level_index > 0),
  attempts INTEGER NOT NULL DEFAULT 0,
  retry_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (portal_user_id, level_index)
);
CREATE INDEX IF NOT EXISTS pending_level_rewards_retry_at_idx ON public.pending_level_rewards (retry_at);

-- Move only undelivered work. Retain historical receipts in the legacy table.
WITH moved AS (
  DELETE FROM public.user_level_coin_rewards WHERE rewarded_at IS NULL
  RETURNING portal_user_id, level_index
)
INSERT INTO public.pending_level_rewards (portal_user_id, level_index)
SELECT portal_user_id, level_index FROM moved
ON CONFLICT DO NOTHING;
COMMIT;
