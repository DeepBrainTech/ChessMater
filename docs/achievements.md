# Freefall Chess achievement tracking

ChessMater owns all achievement tables, counters, thresholds, and unlock decisions.
The portal reads progress and receives signed unlock events in its existing notification feed.
No achievement statistics or new achievement tables are stored in the portal.

## Rules

- `levels`: distinct official cleared levels; targets 10, 20, 30, 40, 50.
- `records`: distinct levels where a completion established, beat, or tied the global fewest-moves record at server processing time; targets 10, 20, 30, 40, 50. This qualification is permanent.
- `noHints`: distinct levels completed without a Hint purchase in their Hint scope before the completion was saved; targets 10, 20, 30, 40, 50. Restart preserves the paid Hint scope; leaving and re-entering creates a new one. Post-win Hint purchases wait until the completion is confirmed.
- `moves`: committed legal player actions, including replays of a level and unsuccessful attempts; targets 50, 150, 500, 1500, 3000. Castling counts once. Undo does not reduce this counter; subsequent moves count again. Gravity, teleport effects, invalid clicks, animations and editor playtests do not count.

Only official levels 1–105 participate. `levelMoveCount` remains the undoable score for the current solution; achievement move totals are separate.

The raised `records` and `noHints` thresholds use rule version 2. `20261027_achievement_rule_versions.sql` preserves prior unlock rows and adds the rule version to their identity. Counters are not reset. Historical portal notifications remain unchanged; old pending events for these two groups are retired from delivery. Reaching a new threshold produces a new, independently deduplicated notification. `levels` and `moves` remain on version 1.

## Storage and delivery

The additive, repeatable `backend/migrations/20261027_achievements.sql` migration runs through `startup-migrations.js` before the API listens. It creates attempt and Hint-scope bindings, per-level qualifications, cumulative move totals, and a persisted unlock outbox.

The game persists pending reports in account-scoped browser storage. A random attempt ID identifies one board attempt, while the Hint-scope ID follows existing Hint restart rules. Reports send a monotonic cumulative move count; the server adds only the unrecorded difference. Completions and new qualifications commit in one transaction with the existing best-score writes. Per-account, per-Hint-scope and per-level transaction locks serialize competing writes.

Pending movement reports flush every five seconds and on transitions, online recovery and page hiding. A failed request is retried using the same attempt identity. Browser storage can be disabled or cleared; unsent reports cannot be recovered after such storage is lost.

`GET /achievements` returns `{gameKey: "chessmater", values: {levels, records, noHints, moves}}` for the authenticated account. The portal proxies this through `/api/games/chessmater/achievements`.

New threshold crossings enqueue one outbox row per account/group/tier. Delivery uses `POST /api/games/chessmater/achievements/events`, with a short-lived JWT scoped to audience `chessmater-achievements`, issuer `chessmater-game`, and purpose `achievement-unlocks`. Configure matching `CHESSMATER_REWARD_SECRET` on both APIs, or use their existing matching `CHESSMATER_JWT_SECRET`; `PORTAL_API_URL` selects the receiving portal. No extra environment variables are required.

Delivery failures stay pending. The API retries every 30 seconds, and portal event IDs deduplicate retries. The portal derives localized names and badge images from validated game/group/tier metadata and reuses the existing notification event stream.

## Existing players

Historical official completions count toward `levels` and can unlock their corresponding notifications when progress is first reconciled. Past Hint use, old record ownership, and historical total actions are not fully reconstructible from best scores; the other counters start with newly tracked attempts. Do not infer cumulative movement from best-score sums.

This preserves the existing client-reported score trust model. It does not add an authoritative server-side chess/physics replay validator.

## Validation

Run `npm test` and `npm --prefix backend test`. To include real PostgreSQL transaction tests, set `CHESSMATER_ACHIEVEMENTS_TEST_DATABASE_URL` to a disposable test database and run `node --test backend/tests/achievements.test.cjs`. These tests create and remove a randomly named isolated schema.
