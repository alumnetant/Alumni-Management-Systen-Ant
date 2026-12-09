import { useState, useEffect, useCallback, useRef, RefObject } from 'react';
import {
  FEED_SEEN_PREFS_EVENT,
  getPersistedSeenIds,
  getShowSeenPreference,
  markIdsAsSeen,
  setShowSeenPreference
} from '../lib/seenFeedStorage';

export function useSeenFeedPreference(uid?: string) {
  const [showSeen, setShowSeenState] = useState<boolean>(() => getShowSeenPreference(uid));
  const [seenCount, setSeenCount] = useState<number>(() => getPersistedSeenIds(uid).length);

  useEffect(() => {
    setShowSeenState(getShowSeenPreference(uid));
    setSeenCount(getPersistedSeenIds(uid).length);
  }, [uid]);

  useEffect(() => {
    const handleSync = (event: Event) => {
      const detail = (event as CustomEvent<{ uid?: string; showSeen?: boolean; seenCount?: number }>)
        ?.detail;
      const targetUid = uid || 'guest';
      if (detail?.uid && detail.uid !== targetUid) return;
      if (typeof detail?.showSeen === 'boolean') {
        setShowSeenState(detail.showSeen);
      } else {
        setShowSeenState(getShowSeenPreference(uid));
      }
      if (typeof detail?.seenCount === 'number') {
        setSeenCount(detail.seenCount);
      } else {
        setSeenCount(getPersistedSeenIds(uid).length);
      }
    };

    window.addEventListener(FEED_SEEN_PREFS_EVENT, handleSync);
    return () => window.removeEventListener(FEED_SEEN_PREFS_EVENT, handleSync);
  }, [uid]);

  const setShowSeen = useCallback(
    (next: boolean) => {
      setShowSeenState(next);
      setShowSeenPreference(uid, next);
    },
    [uid]
  );

  const toggleShowSeen = useCallback(() => {
    setShowSeen(!showSeen);
  }, [showSeen, setShowSeen]);

  return {
    showSeen,
    setShowSeen,
    toggleShowSeen,
    seenCount
  };
}

interface ScrolledPostTrackerOptions {
  containerRef: RefObject<HTMLElement | null>;
  uid?: string;
  enabled: boolean;
  itemSignature: string;
}

/**
 * Tracks non-pinned feed cards once the user has actively scrolled past them
 * (card entered viewport and exited upward above the header/top edge, or passed
 * well above mid-viewport upon leaving/refreshing after scrolling).
 * Never removes currently mounted posts mid-scroll; persists for next refresh/revisit.
 */
export function useScrolledPostTracker({
  containerRef,
  uid,
  enabled,
  itemSignature
}: ScrolledPostTrackerOptions) {
  const enteredViewportRef = useRef<Set<string>>(new Set());
  const sessionMarkedRef = useRef<Set<string>>(new Set());
  const hasScrolledRef = useRef<boolean>(false);

  const flushScrolledItems = useCallback(
    (includePartiallyPassed: boolean) => {
      if (!enabled || !hasScrolledRef.current) return;
      const container = containerRef.current;
      if (!container) return;

      const cards = container.querySelectorAll<HTMLElement>('[data-feed-scroll-item]');
      const toMark: string[] = [];
      const topBarClearance = typeof window !== 'undefined' && window.innerWidth < 1024 ? 56 : 68;

      cards.forEach((el) => {
        const id = el.dataset.feedScrollItem;
        const isPinned = el.dataset.feedPinned === 'true';
        if (!id || isPinned || sessionMarkedRef.current.has(id)) return;

        const rect = el.getBoundingClientRect();
        // Scrolled completely past above the sticky header
        const passedAboveTop = rect.bottom <= topBarClearance + 16;
        // Or user actively scrolled down and this card's top already went above viewport top while viewed
        const scrolledIntoTopEdge =
          includePartiallyPassed &&
          enteredViewportRef.current.has(id) &&
          rect.top < 0;

        if (passedAboveTop || scrolledIntoTopEdge) {
          sessionMarkedRef.current.add(id);
          toMark.push(id);
        }
      });

      if (toMark.length > 0) {
        markIdsAsSeen(uid, toMark);
      }
    },
    [containerRef, enabled, uid]
  );

  useEffect(() => {
    if (!enabled) return;

    const initialY = typeof window !== 'undefined' ? window.scrollY : 0;
    const onScroll = () => {
      if (typeof window !== 'undefined' && Math.abs(window.scrollY - initialY) > 40) {
        hasScrolledRef.current = true;
      } else if (typeof window !== 'undefined' && window.scrollY > 40) {
        hasScrolledRef.current = true;
      }
      flushScrolledItems(false);
    };

    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
    };
  }, [enabled, flushScrolledItems]);

  useEffect(() => {
    if (!enabled) return;
    const container = containerRef.current;
    if (!container || typeof IntersectionObserver === 'undefined') return;

    const observer = new IntersectionObserver(
      (entries) => {
        const toMark: string[] = [];
        for (const entry of entries) {
          const el = entry.target as HTMLElement;
          const id = el.dataset.feedScrollItem;
          const isPinned = el.dataset.feedPinned === 'true';
          if (!id || isPinned) continue;

          if (entry.isIntersecting) {
            enteredViewportRef.current.add(id);
          } else if (
            hasScrolledRef.current &&
            enteredViewportRef.current.has(id) &&
            entry.boundingClientRect.top < 0 &&
            !sessionMarkedRef.current.has(id)
          ) {
            sessionMarkedRef.current.add(id);
            toMark.push(id);
          }
        }
        if (toMark.length > 0) {
          markIdsAsSeen(uid, toMark);
        }
      },
      {
        threshold: [0, 0.25]
      }
    );

    const cards = container.querySelectorAll<HTMLElement>('[data-feed-scroll-item]');
    cards.forEach((el) => {
      if (el.dataset.feedPinned !== 'true') {
        observer.observe(el);
      }
    });

    return () => {
      observer.disconnect();
    };
  }, [containerRef, enabled, uid, itemSignature]);

  useEffect(() => {
    if (!enabled) return;
    const handleFlush = () => {
      flushScrolledItems(true);
    };
    window.addEventListener('beforeunload', handleFlush);
    window.addEventListener('pagehide', handleFlush);
    return () => {
      handleFlush();
      window.removeEventListener('beforeunload', handleFlush);
      window.removeEventListener('pagehide', handleFlush);
    };
  }, [enabled, flushScrolledItems]);

  const flushBeforeRefresh = useCallback(() => {
    flushScrolledItems(true);
  }, [flushScrolledItems]);

  return { flushBeforeRefresh };
}
