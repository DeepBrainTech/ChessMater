/** Durable, account-scoped delivery of monotonic move totals and completions. */
export function createAchievementTracker({ accountId, send, storage, uuid = () => crypto.randomUUID() }) {
  const prefix = `chessmater:achievement:v1:${accountId}:`;
  const entries = new Map();
  let current = null;
  let inFlight = null;
  let completionSaved = false;
  try {
    for (let index = 0; index < (storage?.length || 0); index++) {
      const key = storage.key(index);
      if (!key?.startsWith(prefix)) continue;
      const row = JSON.parse(storage.getItem(key));
      if (row && typeof row.attempt_id === 'string' && Number.isSafeInteger(row.level)
          && row.level >= 1 && row.level <= 105 && Number.isSafeInteger(row.total_moves) && row.total_moves >= 0) {
        entries.set(row.attempt_id, row);
      }
    }
  } catch { /* In-memory delivery still works if browser storage is unavailable. */ }

  function save(row) {
    entries.set(row.attempt_id, row);
    try { storage?.setItem(prefix + row.attempt_id, JSON.stringify(row)); } catch { /* Retry from memory. */ }
  }
  function remove(id, snapshot) {
    entries.delete(id);
    try {
      // Another open tab may already have persisted a newer report for this attempt.
      if (storage?.getItem(prefix + id) === snapshot) storage.removeItem(prefix + id);
    } catch { /* Confirmed rows can safely be retried. */ }
  }
  async function flush() {
    if (inFlight) return inFlight;
    inFlight = (async () => {
      const results = new Map();
      for (const [id, pending] of [...entries]) {
        const snapshot = JSON.parse(JSON.stringify(pending));
        try {
          const path = snapshot.completion ? '/progress' : '/achievement-attempts';
          const body = snapshot.completion ? { ...snapshot.completion, ...snapshot, completion: undefined } : snapshot;
          const data = await send(path, body);
          if (snapshot.completion && current?.attempt_id === id) completionSaved = true;
          results.set(id, data);
          const latest = entries.get(id);
          if (latest && JSON.stringify(latest) === JSON.stringify(snapshot)) remove(id, JSON.stringify(snapshot));
        } catch { /* Retain this attempt for a later retry; other attempts can proceed. */ }
      }
      return results;
    })();
    try { return await inFlight; } finally { inFlight = null; }
  }
  return {
    start(level, hintScopeId) {
      completionSaved = false;
      current = level >= 1 && level <= 105 ? {
        attempt_id: uuid(), hint_scope_id: hintScopeId, level, total_moves: 0,
      } : null;
      if (current) save({ ...current });
    },
    move() {
      if (!current || current.completion) return;
      current.total_moves++;
      save({ ...current });
    },
    async complete(completion) {
      if (!current) return null;
      current = { ...current, completion };
      save(current);
      const id = current.attempt_id;
      let result = (await flush()).get(id);
      // A previous in-flight snapshot may have predated this completion.
      if (!result || entries.get(id)?.completion) result = (await flush()).get(id) || result;
      return result;
    },
    async ensureCompletion() {
      if (!current?.completion) return false;
      if (!completionSaved) await flush();
      return completionSaved;
    },
    flush,
  };
}
