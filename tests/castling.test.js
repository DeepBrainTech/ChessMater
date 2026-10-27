import test from 'node:test';
import assert from 'node:assert/strict';
import { register as rules } from '../src/game/engine/rules.js';
import { register as replay } from '../src/game/engine/replay.js';
import { levels } from '../src/game/levels.js';
import { hasCastlingRight } from '../src/game/castlingMarker.js';

function setup(kingCol = 2, rookCol = 5) {
  const noop = () => {};
  const game = {
    ROWS: 6, COLS: 8, TILE_SIZE: 1, mode: 'play', selectedPlayerIndex: 0,
    CELL_TYPES: { EMPTY: 0, SOLID_BLOCK: 1, PLAYER: 2, GOAL: 3 },
    board: Array.from({ length: 6 }, () => Array(8).fill(0)),
    players: [
      { row: 2, col: kingCol, pieceType: 'king', hasMoved: false },
      { row: 2, col: rookCol, pieceType: 'castle_rook', hasMoved: false },
    ],
    ducks: [], goal: null, objectives: [], targetPieces: [],
    fallingPieces: [], risingPieces: [], pendingMoveCounter: false,
    gravityEnabled: false, antigravityEnabled: false, levelMoveCount: 0,
    visitedSquares: Array.from({ length: 6 }, () => Array(8).fill(false)),
    playerTeleportCooldowns: new Map(), achievementMoves: 0,
    updateStatus: noop, updateMoveCountDisplay: noop,
    completeObjective: noop, checkObjectiveCompletion: noop,
    areAllObjectivesCompleted: () => true,
    isPhaseCell: () => false,
    getPlayerAt: (row, col) => game.players.findIndex(p => p.row === row && p.col === col),
    getDuckAt: (row, col) => game.ducks.findIndex(p => p.row === row && p.col === col),
    getActiveLaserHitOnMove: () => null,
    recordAchievementMove: () => { game.achievementMoves++; },
    saveUndoSnapshot: () => { game.savedPlayers = structuredClone(game.players); },
  };
  for (const p of game.players) game.board[p.row][p.col] = 2;
  game.board[5].fill(1);
  rules(game); replay(game);
  game.resetCurrentLevelMoveTrace();
  return game;
}

test('matching marks identify an unmoved king and special rook, and disappear together', () => {
  const game = setup();
  const marked = () => game.players.map(player => hasCastlingRight(player, game.players));
  assert.deepEqual(marked(), [true, true]);
  game.board[2][3] = 1;
  assert.deepEqual(marked(), [true, true], 'A temporary obstruction does not remove castling rights');
  for (const index of [0, 1]) {
    game.players[index].hasMoved = true;
    assert.deepEqual(marked(), [false, false]);
    game.players[index].hasMoved = false;
    assert.deepEqual(marked(), [true, true], 'Restoring an undo snapshot restores both rights');
  }
  game.players[1].pieceType = 'rook';
  assert.deepEqual(marked(), [false, false], 'Ordinary rooks and unpaired kings have no mark');
  game.players[1].pieceType = 'castle_rook';
  delete game.players[1].hasMoved;
  assert.deepEqual(marked(), [false, false], 'Legacy frames must not invent castling rights');
});

test('castling in either direction moves both pieces and counts exactly once', () => {
  for (const [kingCol, rookCol, expected] of [[2, 5, [4, 3]], [4, 2, [2, 3]]]) {
    const game = setup(kingCol, rookCol);
    assert.equal(game.castleKingWithRook(0, 1), true);
    assert.deepEqual(game.players.map(p => p.col), expected);
    assert.ok(game.players.every(p => p.hasMoved));
    assert.ok(game.savedPlayers.every(p => !p.hasMoved));
    assert.equal(game.levelMoveCount, 1);
    assert.equal(game.achievementMoves, 1);
    assert.equal(game.canCastle(0, 1), false);
    game.tryCapturePendingMoveTrace(false);
    const trace = game.currentLevelMoveTrace.at(-1);
    assert.deepEqual(trace.players.map(p => p.col), expected);
    assert.equal(trace.move.rookTo.col, expected[1]);
  }
});

test('castling rejects moved pieces, other rows, ordinary rooks and blocked paths', () => {
  const cases = [
    g => { g.players[0].hasMoved = true; },
    g => { g.players[1].hasMoved = true; },
    g => { g.players[1].row = 1; },
    g => { g.players[1].pieceType = 'rook'; },
    g => { g.board[2][3] = 1; },
    g => { g.board[2][3] = 4; },
    g => { g.players.push({ row: 2, col: 3, pieceType: 'knight' }); },
    g => { g.ducks.push({ row: 2, col: 4 }); },
    g => { g.gameWon = true; },
  ];
  for (const mutate of cases) {
    const game = setup(); mutate(game);
    assert.equal(game.castleKingWithRook(0, 1), false);
    assert.equal(game.levelMoveCount, 0);
    assert.equal(game.achievementMoves, 0);
  }
  assert.equal(setup(2, 3).canCastle(0, 1), false, 'Adjacent pieces cannot castle');
  assert.equal(setup(2, 2).canCastle(0, 1), false, 'Overlapping pieces cannot castle');
});

test('castling consumes one counter turn when no physics is pending', () => {
  for (const gravity of [false, true]) {
    const game = setup();
    game.goal = { row: 4, col: 7, type: 'counter', counter: 15 };
    game.gravityEnabled = gravity;
    if (gravity) game.board[3].fill(1);
    game.castleKingWithRook(0, 1);
    assert.equal(game.goal.counter, 14);
    assert.equal(game.pendingMoveCounter, false);
  }
});

test('either castling piece can hit a laser along its path without completing the castle', () => {
  for (const hitIndex of [0, 1]) {
    const game = setup();
    const before = structuredClone(game.players);
    game.getActiveLaserHitOnMove = piece => piece === game.players[hitIndex] ? { row: 2, col: 3 } : null;
    let collision;
    game.handleLaserCollision = (...args) => { collision = args; };
    assert.equal(game.castleKingWithRook(0, 1), true);
    assert.deepEqual(collision, [hitIndex, 2, 3]);
    assert.deepEqual(game.players, before);
    assert.equal(game.levelMoveCount, 1);
    assert.equal(game.achievementMoves, 1);
  }
});

test('gravity can separate castled pieces and counter waits until both settle', () => {
  const game = setup();
  game.gravityEnabled = true;
  game.goal = { row: 4, col: 7, type: 'counter', counter: 15 };
  game.board[3][4] = 1; // King is supported; rook drops down its new column.
  game.castleKingWithRook(0, 1);
  assert.equal(game.pendingMoveCounter, true);
  assert.equal(game.goal.counter, 15);
  game.tryCapturePendingMoveTrace(false);
  assert.equal(game.currentLevelMoveTrace.length, 1, 'Replay waits for gravity');
  for (let i = 0; i < 10 && game.fallingPieces.length; i++) game.updateFallingPieces();
  assert.deepEqual(game.players.map(p => [p.row, p.col]), [[2, 4], [4, 3]]);
  assert.equal(game.goal.counter, 14);
  assert.equal(game.pendingMoveCounter, false);
  assert.equal(game.levelMoveCount, 1);
  assert.equal(game.achievementMoves, 1);
  game.tryCapturePendingMoveTrace(false);
  assert.deepEqual(game.currentLevelMoveTrace.at(-1).players, game.players);
});

test('castling honors antigravity even with gravity enabled and records its use', () => {
  const game = setup();
  game.gravityEnabled = true;
  game.antigravityEnabled = true;
  game.goal = { row: 4, col: 7, type: 'counter', counter: 15 };
  game.applyGravity = () => assert.fail('Antigravity must take priority');
  game.applyAntigravity = () => { game.risingPieces.push({ playerIndex: 0 }); };
  game.castleKingWithRook(0, 1);
  assert.equal(game.pendingMoveCounter, true);
  assert.equal(game.goal.counter, 15);
  assert.equal(game.pendingMoveTraceEntry.antigravityApplied, true);
});

test('every official castling level starts with an eligible king and special rook', () => {
  const found = [];
  for (const [index, level] of levels.entries()) {
    if (!level.players.some(p => p.pieceType === 'castle_rook')) continue;
    found.push(index + 1);
    const game = setup();
    game.COLS = level.cols; game.ROWS = level.rows;
    game.players = structuredClone(level.players);
    game.board = structuredClone(level.board);
    game.ducks = level.ducks || [];
    assert.equal(game.canCastle(
      game.players.findIndex(p => p.pieceType === 'king'),
      game.players.findIndex(p => p.pieceType === 'castle_rook'),
    ), true, `Level ${index + 1}`);
  }
  assert.deepEqual(found, [53, 58, 60, 64, 78, 86]);
});
