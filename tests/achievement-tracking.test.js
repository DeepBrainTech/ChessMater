import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAchievementTracker } from '../src/game/achievementTracking.js';
import { register as registerRules } from '../src/game/engine/rules.js';
import { register as registerHints } from '../src/game/engine/commerce.js';

function storage() {
  const values = new Map();
  return { get length() { return values.size; }, key: index => [...values.keys()][index],
    getItem: key => values.get(key), setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) };
}

test('moves persist across failure and restart; new accounts cannot replay another account queue', async () => {
  const saved = storage(), received = [];
  const send = async (path, body) => { received.push({ path, body }); return { success: true }; };
  const tracker = createAchievementTracker({ accountId: '1', storage: saved, send });
  tracker.start(1, crypto.randomUUID());
  tracker.move(); tracker.move();
  tracker.start(1, crypto.randomUUID());
  tracker.move();
  const other = createAchievementTracker({ accountId: '2', storage: saved, send });
  await other.flush();
  assert.equal(received.length, 0);
  const recovered = createAchievementTracker({ accountId: '1', storage: saved, send });
  await recovered.flush();
  assert.deepEqual(received.map(row => row.body.total_moves), [2, 1]);
  assert.equal(new Set(received.map(row => row.body.attempt_id)).size, 2);
  assert.equal(saved.length, 0);
});

test('a completion overtaking an in-flight move snapshot is sent and acknowledged separately', async () => {
  const saved = storage(), received = [];
  let release;
  const tracker = createAchievementTracker({ accountId: '1', storage: saved, send: async (path, body) => {
    received.push({ path, body });
    if (received.length === 1) await new Promise(resolve => { release = resolve; });
    return { success: true };
  } });
  tracker.start(1, crypto.randomUUID()); tracker.move();
  const pending = tracker.flush();
  const completion = tracker.complete({ level: 1, moves: 1, maxUnlocked: 2 });
  release();
  await Promise.all([pending, completion]);
  assert.deepEqual(received.map(row => row.path), ['/achievement-attempts', '/progress']);
  assert.equal(received[1].body.total_moves, 1);
  assert.equal(await tracker.ensureCompletion(), true);
  assert.equal(saved.length, 0);
});

test('offline completions survive a reload and retries reuse the original identity', async () => {
  const saved = storage(), received = [];
  const tracker = createAchievementTracker({ accountId: '1', storage: saved, send: async () => { throw Error('offline'); } });
  tracker.start(2, crypto.randomUUID()); tracker.move(); tracker.move();
  await tracker.complete({ level: 2, moves: 1, maxUnlocked: 3 });
  assert.equal(await tracker.ensureCompletion(), false);
  const before = JSON.parse(saved.getItem(saved.key(0)));
  const recovered = createAchievementTracker({ accountId: '1', storage: saved, send: async (path, body) => {
    received.push({ path, body }); return { success: true };
  } });
  await recovered.flush();
  assert.equal(received[0].path, '/progress');
  assert.equal(received[0].body.attempt_id, before.attempt_id);
  assert.equal(received[0].body.total_moves, 2);
  assert.equal(received[0].body.moves, 1);
});

test('an older tab cannot delete a newer pending movement report from shared storage', async () => {
  const saved = storage(), received = [];
  const send = async (path, body) => { received.push(body.total_moves); return { success: true }; };
  const first = createAchievementTracker({ accountId: '1', storage: saved, send });
  first.start(1, crypto.randomUUID()); first.move();
  const older = createAchievementTracker({ accountId: '1', storage: saved, send });
  first.move();
  await older.flush();
  assert.equal(saved.length, 1);
  const recovered = createAchievementTracker({ accountId: '1', storage: saved, send });
  await recovered.flush();
  assert.deepEqual(received, [1, 2]);
});

test('ordinary committed moves count once; animation scheduling and invalid moves do not count', () => {
  let moves = 0;
  const game = {};
  registerRules(game);
  Object.assign(game, {
    gameWon: false, players: [{ row: 0, col: 0, pieceType: 'king' }], selectedPlayerIndex: 0,
    board: [[0, 0]], CELL_TYPES: { EMPTY: 0, GOAL: 3 }, levelMoveCount: 0,
    isValidMove: () => false, updateStatus() {}, recordAchievementMove() { moves++; },
  });
  game.movePlayer(0, 0, 1);
  assert.equal(moves, 0);
  game.isValidMove = () => true;
  game.startPlayerMoveAnimation = () => true;
  game.movePlayer(0, 0, 1);
  assert.equal(moves, 0);
  Object.assign(game, { saveUndoSnapshot() {}, queueMoveTraceCapture() {}, updateMoveCountDisplay() {},
    getActiveLaserHitOnMove: () => ({ row: 0, col: 1 }), collectObjectivesAlongMove() {}, handleLaserCollision() {} });
  game.movePlayer(0, 0, 1, { animate: false });
  assert.equal(moves, 1);
});

test('post-win Hint spending waits for confirmed completion', async () => {
  let spent = 0;
  const game = {};
  registerHints(game);
  Object.assign(game, {
    gameWon: true, hintRunId: crypto.randomUUID(), currentLevelIndex: 0, hintCredits: 1,
    fewestOtherMovesForLevel: 1, fewestOtherMovesReplayPath: [{}, {}],
    ensureAchievementCompletion: async () => false,
    consumeLocalHintCredit: async () => { spent++; }, syncGameInventory: async () => {}, updateStatus() {},
  });
  assert.equal(await game.useHintForCurrentRun(), false);
  assert.equal(spent, 0);
});
