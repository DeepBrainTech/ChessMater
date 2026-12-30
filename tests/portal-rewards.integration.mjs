// Run via Main_Page/backend/api/tests/game_rewards_stack.py against the isolated Express server.
import assert from 'node:assert/strict';
import { createAchievementTracker } from '../src/game/achievementTracking.js';

const { CHESSMATER_API_URL, TEST_GAME_TOKEN } = process.env;
assert.match(CHESSMATER_API_URL, /^http:\/\/127\.0\.0\.1:\d+$/);
assert.ok(TEST_GAME_TOKEN);
async function post(path, body) {
  const response = await fetch(CHESSMATER_API_URL + path, {
    method: 'POST', headers: { authorization: 'Bearer ' + TEST_GAME_TOKEN, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  assert.equal(response.status, 200, path + ' status ' + response.status);
  return response.json();
}

await post('/api/auth/verify', {});
for (const granted of [true, false]) {
  const pack = await post('/starter-pack/claim', {});
  assert.equal(pack.granted, granted);
  assert.deepEqual([pack.hintCredits, pack.undoCredits, pack.antigravityCredits], [3, 2, 1]);
}
let completion;
const tracker = createAchievementTracker({
  accountId: 'integration',
  send(path, body) {
    if (path === '/progress') completion = body;
    return post(path, body);
  },
});
// Exercise the client reporting contract with synthetic move counts on fresh levels.
for (let level = 1; level <= 10; level++) {
  tracker.start(level, crypto.randomUUID());
  for (let move = 0; move < 8; move++) tracker.move();
  await tracker.flush();
  const result = await tracker.complete({ level, moves: 8, maxUnlocked: level + 1 });
  assert.equal(result?.coinReward, 200, 'first clear of ' + level);
  assert.equal(result.rewardPending, false);
  assert.equal((await post('/progress', completion)).coinReward, 0);
  const balances = await post('/starter-pack/claim', {});
  assert.equal(balances.granted, false);
  assert.deepEqual([balances.hintCredits, balances.undoCredits, balances.antigravityCredits], [3, 2, 1]);
}
console.log('Freefall: 10 first clears, 10 retries, 200 coins each first clear');
