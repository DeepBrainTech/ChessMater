const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFile } = require('node:fs/promises');
const { randomUUID } = require('node:crypto');
const { Pool } = require('pg');
const jwt = require('jsonwebtoken');
const { validateAttempt, lockHint, trackAttempt, completeAttempt, unlockAchievements, readValues, deliverNotifications } = require('../achievements');

test('invalid or unofficial attempts cannot be tracked', () => {
  const valid = { attempt_id: randomUUID(), hint_scope_id: randomUUID(), level: 1, total_moves: 0 };
  assert.doesNotThrow(() => validateAttempt(valid));
  for (const patch of [{ level: 0 }, { level: 106 }, { total_moves: -1 }, { total_moves: 1.5 }, { attempt_id: 'wrong' }]) {
    assert.throws(() => validateAttempt({ ...valid, ...patch }), { status: 400 });
  }
});

test('notification outbox remains pending until the portal confirms all achievements', async () => {
  const events = [{ group: 'records', tier: 0, target: 10, rule_version: 2 }];
  let marked = 0;
  const pool = { query: async sql => sql.startsWith('SELECT') ? { rows: events } : (marked++, { rows: [] }) };
  const secret = process.env.CHESSMATER_REWARD_SECRET;
  process.env.CHESSMATER_REWARD_SECRET = 'achievement-outbox-test-secret';
  try {
    await assert.rejects(deliverNotifications(pool, '1', async () => ({ ok: true, json: async () => ({ success: true, data: { game_key: 'chessmater', accepted: [] } }) })));
    assert.equal(marked, 0);
    await deliverNotifications(pool, '1', async (url, options) => {
      const claims = jwt.verify(options.headers.Authorization.slice(7), process.env.CHESSMATER_REWARD_SECRET,
        { audience: 'chessmater-achievements', issuer: 'chessmater-game' });
      assert.equal(claims.user_id, '1');
      assert.equal(claims.purpose, 'achievement-unlocks');
      assert.deepEqual(claims.achievements, events);
      return { ok: true, json: async () => ({ success: true, data: { game_key: 'chessmater', accepted: events } }) };
    });
    assert.equal(marked, 1);
  } finally {
    if (secret === undefined) delete process.env.CHESSMATER_REWARD_SECRET;
    else process.env.CHESSMATER_REWARD_SECRET = secret;
  }
});

test('PostgreSQL migration, retries, record ties, hints and permanent unlocks', {
  skip: !process.env.CHESSMATER_ACHIEVEMENTS_TEST_DATABASE_URL,
}, async () => {
  const url = process.env.CHESSMATER_ACHIEVEMENTS_TEST_DATABASE_URL;
  const admin = new Pool({ connectionString: url });
  const schema = 'achievement_test_' + randomUUID().replaceAll('-', '');
  let pool;
  const attempt = (level, count = 10, scope = randomUUID()) => ({ attempt_id: randomUUID(), hint_scope_id: scope, level, total_moves: count });
  async function transaction(operation) {
    const client = await pool.connect();
    try { await client.query('BEGIN'); const result = await operation(client); await client.query('COMMIT'); return result; }
    catch (error) { await client.query('ROLLBACK'); throw error; }
    finally { client.release(); }
  }
  async function win(user, body, moves = 10) {
    return transaction(async client => {
      await completeAttempt(client, user, body, moves);
      await client.query(`INSERT INTO user_level_stats VALUES ($1,$2,$3) ON CONFLICT (portal_user_id,level_index)
        DO UPDATE SET best_moves = LEAST(user_level_stats.best_moves,EXCLUDED.best_moves)`, [user, body.level, moves]);
      await client.query(`INSERT INTO level_best_replays VALUES ($1,$2) ON CONFLICT (level_index)
        DO UPDATE SET best_moves = LEAST(level_best_replays.best_moves,EXCLUDED.best_moves)`, [body.level, moves]);
      return unlockAchievements(client, user);
    });
  }
  try {
    await admin.query(`CREATE SCHEMA ${schema}`);
    pool = new Pool({ connectionString: url, options: `-c search_path=${schema}`, max: 8 });
    await pool.query(`CREATE TABLE user_level_stats (portal_user_id TEXT, level_index INT, best_moves INT, PRIMARY KEY(portal_user_id,level_index));
      CREATE TABLE level_best_replays (level_index INT PRIMARY KEY, best_moves INT);
      CREATE TABLE user_hint_credit_uses (portal_user_id TEXT, request_id TEXT, PRIMARY KEY(portal_user_id,request_id));`);
    const migration = await readFile(require('node:path').join(__dirname, '../migrations/20261027_achievements.sql'), 'utf8');
    await pool.query(migration); await pool.query(migration);
    await pool.query("INSERT INTO achievement_unlocks (portal_user_id,achievement_group,tier,target) VALUES ('99','records',0,1)");
    const versions = await readFile(require('node:path').join(__dirname, '../migrations/20261027_achievement_rule_versions.sql'), 'utf8');
    await pool.query(versions); await pool.query(versions);
    const first = attempt(1, 50);
    await Promise.all([50, 30, 50].map(count => transaction(client => trackAttempt(client, '1', { ...first, total_moves: count }))));
    assert.equal((await readValues(pool, '1')).moves, 50);
    let values = await win('1', first);
    assert.deepEqual(values, { levels: 1, records: 1, noHints: 1, moves: 50 });
    assert.deepEqual(await win('1', first), values);
    await assert.rejects(transaction(client => trackAttempt(client, '1', { ...first, level: 2 })));
    await assert.rejects(transaction(client => trackAttempt(client, '1', { ...first, total_moves: 51 })));
    await win('2', attempt(1, 9), 9);
    assert.equal((await readValues(pool, '1')).records, 1);
    await win('3', attempt(1, 9), 9);
    assert.equal((await readValues(pool, '3')).records, 1);
    const scope = randomUUID();
    await pool.query('INSERT INTO user_hint_credit_uses VALUES ($1,$2)', ['1', scope]);
    await win('1', attempt(2, 10, scope));
    assert.equal((await readValues(pool, '1')).noHints, 1);
    await win('1', attempt(2, 10, scope));
    assert.equal((await readValues(pool, '1')).noHints, 1);
    await win('1', attempt(2));
    assert.equal((await readValues(pool, '1')).noHints, 2);
    const unlocks = await pool.query("SELECT * FROM achievement_unlocks WHERE portal_user_id='1' AND achievement_group='noHints'");
    assert.equal(unlocks.rows.length, 0);
    await pool.query("INSERT INTO user_level_stats VALUES ('1',106,1)");
    assert.equal((await readValues(pool, '1')).levels, 2);
    await assert.rejects(transaction(async client => { await trackAttempt(client, '1', attempt(3, 100)); throw Error('rollback'); }));
    assert.equal((await readValues(pool, '1')).moves, 80);
    const pendingHint = attempt(3);
    const hintClient = await pool.connect();
    try {
      await hintClient.query('BEGIN');
      await lockHint(hintClient, '4', pendingHint.hint_scope_id);
      await hintClient.query('INSERT INTO user_hint_credit_uses VALUES ($1,$2)', ['4', pendingHint.hint_scope_id]);
      const completion = win('4', pendingHint);
      await hintClient.query('COMMIT');
      assert.equal((await completion).noHints, 0);
    } finally { hintClient.release(); }
    await pool.query(`INSERT INTO user_level_achievements (portal_user_id, level_index, record_achieved_at, no_hint_achieved_at)
      SELECT '99', i, NOW(), NOW() FROM generate_series(1,9) i`);
    await transaction(client => unlockAchievements(client, '99'));
    assert.equal((await pool.query("SELECT * FROM achievement_unlocks WHERE portal_user_id='99' AND rule_version=2")).rows.length, 0);
    await pool.query("INSERT INTO user_level_achievements (portal_user_id, level_index, record_achieved_at, no_hint_achieved_at) VALUES ('99',10,NOW(),NOW())");
    await transaction(client => unlockAchievements(client, '99'));
    const current = await pool.query("SELECT * FROM achievement_unlocks WHERE portal_user_id='99' AND rule_version=2");
    assert.equal(current.rows.length, 2);
    assert.ok(current.rows.every(row => row.target === 10 && row.tier === 0));
    const secretBefore = process.env.CHESSMATER_REWARD_SECRET;
    process.env.CHESSMATER_REWARD_SECRET = 'threshold-migration-test-secret';
    try {
      await deliverNotifications(pool, '99', async (url, options) => {
        const events = jwt.decode(options.headers.Authorization.slice(7)).achievements;
        assert.equal(events.length, 2);
        assert.ok(events.every(event => event.target === 10 && event.rule_version === 2));
        return { ok: true, json: async () => ({ success: true, data: { game_key: 'chessmater', accepted: events } }) };
      });
    } finally {
      if (secretBefore === undefined) delete process.env.CHESSMATER_REWARD_SECRET;
      else process.env.CHESSMATER_REWARD_SECRET = secretBefore;
    }
    const history = await pool.query("SELECT * FROM achievement_unlocks WHERE portal_user_id='99' AND rule_version=1");
    assert.equal(history.rows.length, 1);
    assert.equal(history.rows[0].target, 1);
    assert.equal(history.rows[0].notified_at, null);
  } finally {
    if (pool) await pool.end();
    await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin.end();
  }
});
