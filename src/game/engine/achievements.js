import { session } from '../../services/session.js';
import { createAchievementTracker } from '../achievementTracking.js';

export function register(game) {
  let tracker = null;
  let owner = null;
  const account = () => String(session.cmUser?.portal_user_id || session.cmUser?.user_id || '');
  function getTracker() {
    if (game.CM_EDITOR_PAGE) return null;
    const id = account();
    if (!id || !/^\d+$/.test(id)) return null;
    if (tracker && owner === id) return tracker;
    owner = id;
    let storage;
    try { storage = window.localStorage; } catch { /* Storage may be disabled. */ }
    tracker = createAchievementTracker({ accountId: id, storage, send: async (path, body) => {
      if (account() !== id) throw new Error('Achievement account changed');
      const response = await game.apiFetchWithAuthRetry(path, {
        method: 'POST', headers: game.buildAuthHeaders(), body: JSON.stringify(body), keepalive: path !== '/progress',
      });
      const data = await response.json();
      if (!response.ok || !data.success) throw new Error('Achievement delivery pending');
      return data;
    } });
    return tracker;
  }
  game.startAchievementAttempt = () => {
    const level = game.currentLevelIndex + 1;
    const scope = game.hintRunId;
    const start = () => {
      if (game.hintRunId !== scope || game.currentLevelIndex + 1 !== level || !game.lifecycle.active) return;
      getTracker()?.start(level, scope);
      void getTracker()?.flush();
    };
    if (getTracker()) start();
    else void session.authReady.then(start).catch(() => {});
  };
  game.recordAchievementMove = () => getTracker()?.move();
  game.flushAchievementTracking = () => getTracker()?.flush();
  game.queueAchievementCompletion = data => getTracker()?.complete(data) || Promise.resolve(null);
  game.ensureAchievementCompletion = () => getTracker()?.ensureCompletion() || Promise.resolve(false);
}

export function initialize(game) {
  if (game.CM_EDITOR_PAGE) return;
  game.lifecycle.setInterval(() => { void game.flushAchievementTracking(); }, 5000);
  game.lifecycle.listen(window, 'online', () => { void game.flushAchievementTracking(); });
  game.lifecycle.listen(window, 'pagehide', () => { void game.flushAchievementTracking(); });
  game.lifecycle.listen(document, 'visibilitychange', () => {
    if (document.visibilityState === 'hidden') void game.flushAchievementTracking();
  });
}
