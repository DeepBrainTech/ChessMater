const jwt = require('jsonwebtoken');

const GAME_KEY = 'chessmater';
const COINS_PER_LEVEL = 200;
// Keep this bound in sync with the official level catalogue.
const LAST_REWARDED_LEVEL = 105;

async function deliverLevelReward(pool, userId, level, send = fetch) {
  // Reserve one due row before HTTP. Concurrent workers skip it until retry_at.
  const pending = await pool.query(`UPDATE pending_level_rewards
    SET attempts = attempts + 1,
        retry_at = NOW() + (ARRAY[30, 60, 120, 300, 900])[LEAST(attempts + 1, 5)] * INTERVAL '1 second'
    WHERE portal_user_id = $1 AND level_index = $2 AND retry_at <= NOW()
    RETURNING attempts`, [String(userId), level]);
  if (!pending.rows.length) return false;
  const secret = process.env.CHESSMATER_JWT_SECRET?.trim();
  const token = jwt.sign({ user_id: String(userId), level, purpose: 'first-clear-reward' }, secret, {
    algorithm: process.env.CHESSMATER_JWT_ALG || 'HS256',
    audience: `${GAME_KEY}-level-reward`, issuer: `${GAME_KEY}-game`, expiresIn: 60,
  });
  const base = (process.env.PORTAL_API_URL || 'https://api.deepbraintechnology.com').replace(/\/$/, '');
  const response = await send(`${base}/api/games/${GAME_KEY}/level-rewards/claim`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}` }, redirect: 'error', signal: AbortSignal.timeout(4000),
  });
  const data = await response.json();
  if (!response.ok || data.success !== true || data.data?.mode != null || data.data?.game_key !== GAME_KEY || data.data?.level !== level
      || data.data?.rewards?.coins !== COINS_PER_LEVEL) {
    throw new Error('Portal did not confirm the level reward');
  }
  const marked = await pool.query(`DELETE FROM pending_level_rewards
    WHERE portal_user_id = $1 AND level_index = $2 AND attempts = $3 RETURNING level_index`,
    [String(userId), level, pending.rows[0].attempts]);
  return marked.rows.length > 0;
}

async function retryLevelRewards(pool) {
  const due = await pool.query(`SELECT portal_user_id, level_index FROM pending_level_rewards
    WHERE retry_at <= NOW() ORDER BY retry_at LIMIT 10`);
  for (const row of due.rows) {
    await deliverLevelReward(pool, row.portal_user_id, row.level_index);
  }
}

let timer;
function startLevelRewardRetry(pool) {
  if (timer) return;
  let running = false;
  timer = setInterval(async () => {
    if (running) return;
    running = true;
    try { await retryLevelRewards(pool); }
    catch { console.warn('First-clear reward pending. Background delivery will retry.'); }
    finally { running = false; }
  }, 10000).unref();
}

function registerLevelRewards({ app, authenticate, pool }) {
  app.post('/level-rewards/claim', authenticate, async (req, res) => {
    try {
      const pending = await pool.query(`SELECT level_index FROM pending_level_rewards
        WHERE portal_user_id = $1 AND retry_at <= NOW() ORDER BY retry_at LIMIT 10`, [String(req.user.user_id)]);
      const awardedLevels = [];
      for (const row of pending.rows) {
        if (await deliverLevelReward(pool, req.user.user_id, row.level_index)) awardedLevels.push(row.level_index);
      }
      res.json({ success: true, awardedLevels, coinsPerLevel: COINS_PER_LEVEL });
    } catch (error) {
      console.error('Level reward delivery pending:', error.message);
      res.status(503).json({ error: 'Level reward delivery pending' });
    }
  });
}

module.exports = { COINS_PER_LEVEL, LAST_REWARDED_LEVEL, deliverLevelReward, retryLevelRewards, startLevelRewardRetry, registerLevelRewards };
