const jwt = require('jsonwebtoken');

const TARGETS = Object.freeze({
  levels: [10, 20, 30, 40, 50], records: [10, 20, 30, 40, 50],
  noHints: [10, 20, 30, 40, 50], moves: [50, 150, 500, 1500, 3000],
});
const RULE_VERSIONS = Object.freeze({ levels: 1, records: 2, noHints: 2, moves: 1 });
const ACTIVE_UNLOCKS = "((achievement_group IN ('levels', 'moves') AND rule_version = 1) OR (achievement_group IN ('records', 'noHints') AND rule_version = 2))";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function invalid(message) {
  const error = new Error(message);
  error.status = 400;
  return error;
}

function validateAttempt(body) {
  if (!body || !UUID.test(body.attempt_id || '') || !UUID.test(body.hint_scope_id || '')
      || !Number.isSafeInteger(body.level) || body.level < 1 || body.level > 105
      || !Number.isSafeInteger(body.total_moves) || body.total_moves < 0 || body.total_moves > 1000000) {
    throw invalid('Invalid achievement attempt');
  }
}

async function lockUser(client, userId) {
  await client.query("SELECT pg_advisory_xact_lock(hashtext('chessmater-achievements'), hashtext($1))", [String(userId)]);
}

async function lockHint(client, userId, scopeId) {
  await client.query("SELECT pg_advisory_xact_lock(hashtext('chessmater-hint'), hashtext($1))", [`${userId}:${scopeId}`]);
}

async function trackAttempt(client, userId, body) {
  validateAttempt(body);
  const uid = String(userId);
  await lockUser(client, uid);
  await lockHint(client, uid, body.hint_scope_id);
  await client.query(`INSERT INTO achievement_hint_scopes (portal_user_id, hint_scope_id, level_index)
    VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [uid, body.hint_scope_id, body.level]);
  const scope = await client.query('SELECT level_index FROM achievement_hint_scopes WHERE portal_user_id = $1 AND hint_scope_id = $2', [uid, body.hint_scope_id]);
  if (scope.rows[0].level_index !== body.level) throw invalid('Hint scope belongs to another level');
  await client.query(`INSERT INTO achievement_attempts (portal_user_id, attempt_id, hint_scope_id, level_index)
    VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`, [uid, body.attempt_id, body.hint_scope_id, body.level]);
  const result = await client.query(`SELECT * FROM achievement_attempts
    WHERE portal_user_id = $1 AND attempt_id = $2 FOR UPDATE`, [uid, body.attempt_id]);
  const attempt = result.rows[0];
  if (attempt.level_index !== body.level || attempt.hint_scope_id !== body.hint_scope_id.toLowerCase()) {
    throw invalid('Attempt identity cannot change');
  }
  const difference = Math.max(0, body.total_moves - Number(attempt.submitted_moves));
  if (attempt.completed_at && difference) throw invalid('Completed attempt cannot receive new moves');
  if (difference) {
    await client.query(`UPDATE achievement_attempts SET submitted_moves = $3
      WHERE portal_user_id = $1 AND attempt_id = $2`, [uid, body.attempt_id, body.total_moves]);
    await client.query(`INSERT INTO user_achievement_totals (portal_user_id, total_moves) VALUES ($1, $2)
      ON CONFLICT (portal_user_id) DO UPDATE SET total_moves = user_achievement_totals.total_moves + EXCLUDED.total_moves`, [uid, difference]);
  }
  return attempt;
}

async function completeAttempt(client, userId, body, moves) {
  const attempt = await trackAttempt(client, userId, body);
  if (!Number.isSafeInteger(moves) || moves < 0 || moves > body.total_moves) throw invalid('Invalid completion moves');
  if (attempt.completed_at) {
    if (attempt.completion_moves !== moves) throw invalid('Completion cannot change');
    return;
  }
  // Lock even when this level has no existing record row.
  await client.query("SELECT pg_advisory_xact_lock(hashtext('chessmater-record'), $1)", [body.level]);
  const record = await client.query('SELECT best_moves FROM level_best_replays WHERE level_index = $1', [body.level]);
  const achievedRecord = !record.rows.length || moves <= record.rows[0].best_moves;
  const hints = await client.query('SELECT 1 FROM user_hint_credit_uses WHERE portal_user_id = $1 AND request_id = $2', [String(userId), body.hint_scope_id]);
  await client.query(`INSERT INTO user_level_achievements (portal_user_id, level_index, record_achieved_at, record_moves, no_hint_achieved_at)
    VALUES ($1, $2, CASE WHEN $3 THEN NOW() END, CASE WHEN $3 THEN $4::int END, CASE WHEN $5 THEN NOW() END)
    ON CONFLICT (portal_user_id, level_index) DO UPDATE SET
      record_achieved_at = COALESCE(user_level_achievements.record_achieved_at, EXCLUDED.record_achieved_at),
      record_moves = COALESCE(user_level_achievements.record_moves, EXCLUDED.record_moves),
      no_hint_achieved_at = COALESCE(user_level_achievements.no_hint_achieved_at, EXCLUDED.no_hint_achieved_at)`,
  [String(userId), body.level, achievedRecord, moves, !hints.rows.length]);
  await client.query(`UPDATE achievement_attempts SET completed_at = NOW(), completion_moves = $3
    WHERE portal_user_id = $1 AND attempt_id = $2`, [String(userId), body.attempt_id, moves]);
}

async function readValues(client, userId) {
  const result = await client.query(`SELECT
    (SELECT COUNT(*)::int FROM user_level_stats WHERE portal_user_id = $1 AND level_index BETWEEN 1 AND 105 AND best_moves >= 0) AS levels,
    (SELECT COUNT(*)::int FROM user_level_achievements WHERE portal_user_id = $1 AND record_achieved_at IS NOT NULL) AS records,
    (SELECT COUNT(*)::int FROM user_level_achievements WHERE portal_user_id = $1 AND no_hint_achieved_at IS NOT NULL) AS "noHints",
    COALESCE((SELECT total_moves FROM user_achievement_totals WHERE portal_user_id = $1), 0) AS moves`, [String(userId)]);
  return Object.fromEntries(Object.keys(TARGETS).map(group => [group, Number(result.rows[0][group])]));
}

async function unlockAchievements(client, userId) {
  const values = await readValues(client, userId);
  for (const [group, targets] of Object.entries(TARGETS)) {
    for (const [tier, target] of targets.entries()) {
      if (values[group] >= target) await client.query(`INSERT INTO achievement_unlocks
        (portal_user_id, achievement_group, tier, target, rule_version) VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING`, [String(userId), group, tier, target, RULE_VERSIONS[group]]);
    }
  }
  return values;
}

const deliveries = new Map();
function deliverNotifications(pool, userId, send = fetch) {
  const uid = String(userId);
  if (deliveries.has(uid)) return deliveries.get(uid);
  const pending = (async () => {
    const rows = await pool.query(`SELECT achievement_group AS "group", tier, target, rule_version FROM achievement_unlocks
      WHERE portal_user_id = $1 AND notified_at IS NULL AND ${ACTIVE_UNLOCKS} ORDER BY unlocked_at, achievement_group, tier LIMIT 20`, [uid]);
    if (!rows.rows.length) return;
    const secret = process.env.CHESSMATER_REWARD_SECRET || process.env.CHESSMATER_JWT_SECRET;
    const token = jwt.sign({ user_id: uid, purpose: 'achievement-unlocks', achievements: rows.rows }, secret, {
      algorithm: process.env.CHESSMATER_JWT_ALG || 'HS256', audience: 'chessmater-achievements', issuer: 'chessmater-game', expiresIn: 60,
    });
    const base = (process.env.PORTAL_API_URL || 'https://api.deepbraintechnology.com').replace(/\/$/, '');
    const response = await send(`${base}/api/games/chessmater/achievements/events`, {
      method: 'POST', headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(8000),
    });
    const data = await response.json();
    const accepted = data.data?.accepted;
    if (!response.ok || !data.success || data.data?.game_key !== 'chessmater' || !Array.isArray(accepted)
        || !rows.rows.every(row => accepted.some(item => item.group === row.group && item.tier === row.tier))) {
      throw new Error('Portal did not confirm achievement delivery');
    }
    for (const row of rows.rows) await pool.query(`UPDATE achievement_unlocks SET notified_at = NOW()
      WHERE portal_user_id = $1 AND achievement_group = $2 AND tier = $3 AND rule_version = $4 AND notified_at IS NULL`, [uid, row.group, row.tier, row.rule_version]);
  })().finally(() => deliveries.delete(uid));
  deliveries.set(uid, pending);
  return pending;
}

function notifyLater(pool, userId) {
  void deliverNotifications(pool, userId).catch(error => console.warn('Achievement notification pending:', error.message));
}

function registerAchievements({ app, authenticate, pool }) {
  app.post('/achievement-attempts', authenticate, async (req, res) => {
    let client;
    try {
      validateAttempt(req.body);
      client = await pool.connect();
      await client.query('BEGIN');
      await trackAttempt(client, req.user.user_id, req.body);
      await unlockAchievements(client, req.user.user_id);
      await client.query('COMMIT');
      res.json({ success: true, attempt_id: req.body.attempt_id, total_moves: req.body.total_moves });
      notifyLater(pool, req.user.user_id);
    } catch (error) {
      if (client) await client.query('ROLLBACK').catch(() => {});
      res.status(error.status || 500).json({ error: error.status ? error.message : 'Could not track achievement attempt' });
    } finally { client?.release(); }
  });
  app.get('/achievements', authenticate, async (req, res) => {
    let client;
    try {
      client = await pool.connect();
      await client.query('BEGIN');
      await lockUser(client, req.user.user_id);
      const values = await unlockAchievements(client, req.user.user_id);
      await client.query('COMMIT');
      res.set('Cache-Control', 'no-store').json({ gameKey: 'chessmater', values });
      notifyLater(pool, req.user.user_id);
    } catch (error) {
      if (client) await client.query('ROLLBACK').catch(() => {});
      res.status(500).json({ error: 'Could not load achievements' });
    } finally { client?.release(); }
  });
  // Persisted unlocks are retried even after the browser closes.
  const timer = setInterval(async () => {
    try {
      const pending = await pool.query(`SELECT DISTINCT portal_user_id FROM achievement_unlocks WHERE notified_at IS NULL AND ${ACTIVE_UNLOCKS} LIMIT 50`);
      await Promise.allSettled(pending.rows.map(row => deliverNotifications(pool, row.portal_user_id)));
    } catch (error) { console.warn('Achievement delivery retry failed:', error.message); }
  }, 30000);
  timer.unref();
  return timer;
}

module.exports = { TARGETS, validateAttempt, lockHint, trackAttempt, completeAttempt, readValues,
  unlockAchievements, deliverNotifications, notifyLater, registerAchievements };
