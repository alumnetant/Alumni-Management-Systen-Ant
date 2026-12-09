const SEEN_IDS_KEY_PREFIX = 'scc_feed_seen_ids_v1_';
const SHOW_SEEN_KEY_PREFIX = 'scc_feed_show_seen_v1_';
const MAX_PERSISTED_SEEN_IDS = 500;

export const FEED_SEEN_PREFS_EVENT = 'applet:feed-seen-prefs-changed';
export const FEED_REFRESH_EVENT = 'applet:refresh-feed';

function getStorageKey(prefix: string, uid?: string): string {
  const safeUid = (uid || 'guest').trim() || 'guest';
  return `${prefix}${safeUid}`;
}

export function getPersistedSeenIds(uid?: string): string[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(getStorageKey(SEEN_IDS_KEY_PREFIX, uid));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const unique: string[] = [];
    const seen = new Set<string>();
    for (const item of parsed) {
      if (typeof item === 'string' && item && !seen.has(item)) {
        seen.add(item);
        unique.push(item);
      }
    }
    return unique.slice(-MAX_PERSISTED_SEEN_IDS);
  } catch {
    return [];
  }
}

export function getPersistedSeenSet(uid?: string): Set<string> {
  return new Set(getPersistedSeenIds(uid));
}

export function markIdsAsSeen(uid: string | undefined, ids: string[]): string[] {
  if (!Array.isArray(ids) || ids.length === 0) {
    return getPersistedSeenIds(uid);
  }
  const existing = getPersistedSeenIds(uid);
  const existingSet = new Set(existing);
  let changed = false;

  const merged = [...existing];
  for (const rawId of ids) {
    if (typeof rawId !== 'string') continue;
    const id = rawId.trim();
    if (!id || existingSet.has(id)) continue;
    existingSet.add(id);
    merged.push(id);
    changed = true;
  }

  if (!changed) return existing;

  const bounded = merged.slice(-MAX_PERSISTED_SEEN_IDS);
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(getStorageKey(SEEN_IDS_KEY_PREFIX, uid), JSON.stringify(bounded));
      window.dispatchEvent(
        new CustomEvent(FEED_SEEN_PREFS_EVENT, {
          detail: { uid: uid || 'guest', seenCount: bounded.length }
        })
      );
    } catch {
      // Ignore storage quota errors cleanly
    }
  }
  return bounded;
}

export function getShowSeenPreference(uid?: string): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(getStorageKey(SHOW_SEEN_KEY_PREFIX, uid)) === 'true';
  } catch {
    return false;
  }
}

export function setShowSeenPreference(uid: string | undefined, showSeen: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      getStorageKey(SHOW_SEEN_KEY_PREFIX, uid),
      showSeen ? 'true' : 'false'
    );
    window.dispatchEvent(
      new CustomEvent(FEED_SEEN_PREFS_EVENT, {
        detail: { uid: uid || 'guest', showSeen }
      })
    );
  } catch {
    // Ignore storage quota errors cleanly
  }
}
