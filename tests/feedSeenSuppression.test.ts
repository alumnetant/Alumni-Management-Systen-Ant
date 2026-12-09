import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import http from 'http';
import type { AddressInfo } from 'net';
import {
  getPersistedSeenIds,
  getPersistedSeenSet,
  getShowSeenPreference,
  markIdsAsSeen,
  setShowSeenPreference
} from '../src/lib/seenFeedStorage';
import { filterSeenHighlightItems } from '../src/hooks/useAlumniFeed';
import { PostModerationEngine } from '../src/server/postModeration/moderationEngine';
import { createPostModerationRouter } from '../src/server/postModeration/moderationRouter';
import express from 'express';
import type { FeedItem } from '../src/types/feed';

function createMemoryStorage() {
  const store = new Map<string, string>();
  return {
    getItem: (key: string) => (store.has(key) ? store.get(key)! : null),
    setItem: (key: string, val: string) => {
      store.set(key, String(val));
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    }
  };
}

describe('Feed Seen-Post Storage & Highlight Suppression', () => {
  beforeEach(() => {
    const localStorage = createMemoryStorage();
    vi.stubGlobal('window', {
      localStorage,
      dispatchEvent: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn()
    });
    vi.stubGlobal('CustomEvent', class {
      type: string;
      detail: unknown;
      constructor(type: string, init?: { detail?: unknown }) {
        this.type = type;
        this.detail = init?.detail;
      }
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('persists scrolled IDs per user without duplicates and enforces bounded history', () => {
    markIdsAsSeen('usr_alice', ['post_1', 'post_2', 'post_1']);
    markIdsAsSeen('usr_bob', ['post_9']);

    expect(getPersistedSeenIds('usr_alice')).toEqual(['post_1', 'post_2']);
    expect(getPersistedSeenSet('usr_alice').has('post_2')).toBe(true);
    expect(getPersistedSeenIds('usr_bob')).toEqual(['post_9']);

    const many = Array.from({ length: 550 }, (_, idx) => `bulk_${idx}`);
    markIdsAsSeen('usr_alice', many);
    const aliceIds = getPersistedSeenIds('usr_alice');
    expect(aliceIds.length).toBe(500);
    expect(aliceIds[aliceIds.length - 1]).toBe('bulk_549');
  });

  it('persists Show Seen preference per user defaulting to false', () => {
    expect(getShowSeenPreference('usr_alice')).toBe(false);
    setShowSeenPreference('usr_alice', true);
    expect(getShowSeenPreference('usr_alice')).toBe(true);
    expect(getShowSeenPreference('usr_bob')).toBe(false);
  });

  it('hides seen Highlight items when showSeen is false, keeps pinned notices, and reveals on Show Seen or search', () => {
    const pinnedAnn: FeedItem = {
      id: 'announcement_pinned',
      type: 'announcement',
      timestamp: new Date().toISOString(),
      title: 'Pinned Circular',
      body: 'Official pinned circular for all alumni.',
      author: { name: 'Registrar', role: 'Admin', isVerified: true },
      categoryTag: 'Official',
      reactions: { count: 0, reactionCounts: { like: 0, love: 0, celebrate: 0, insightful: 0 } },
      comments: [],
      commentsCount: 0,
      relevanceScore: 100,
      metadata: { isPinned: true },
      rawItem: {}
    };
    const seenEvent: FeedItem = {
      ...pinnedAnn,
      id: 'event_seen_1',
      type: 'event',
      title: 'Homecoming Mixer',
      metadata: { isPinned: false }
    };
    const unseenJob: FeedItem = {
      ...pinnedAnn,
      id: 'opportunity_unseen_2',
      type: 'opportunity',
      title: 'Software Engineer',
      metadata: { isPinned: false }
    };

    const hiddenIds = new Set(['announcement_pinned', 'event_seen_1']);

    const hiddenRefresh = filterSeenHighlightItems([pinnedAnn, seenEvent, unseenJob], {
      showSeen: false,
      searchQuery: '',
      hiddenIds
    });
    expect(hiddenRefresh.map((i) => i.id)).toEqual(['announcement_pinned', 'opportunity_unseen_2']);

    const showSeenOn = filterSeenHighlightItems([pinnedAnn, seenEvent, unseenJob], {
      showSeen: true,
      searchQuery: '',
      hiddenIds
    });
    expect(showSeenOn.map((i) => i.id)).toEqual([
      'announcement_pinned',
      'event_seen_1',
      'opportunity_unseen_2'
    ]);

    const activeSearch = filterSeenHighlightItems([pinnedAnn, seenEvent, unseenJob], {
      showSeen: false,
      searchQuery: 'Homecoming',
      hiddenIds
    });
    expect(activeSearch.map((i) => i.id)).toEqual([
      'announcement_pinned',
      'event_seen_1',
      'opportunity_unseen_2'
    ]);
  });
});

describe('POST /api/feed/query Scrolled Post Exclusion & Pinned Preservation', () => {
  let server: http.Server;
  let baseUrl = '';
  let engine: PostModerationEngine;

  beforeAll(async () => {
    engine = new PostModerationEngine({ persistToDisk: false, emailEnabled: false });
    const adminActor = { uid: 'usr_admin_1', name: 'College Admin', email: 'admin@scc.edu', role: 'admin' };
    const alumActor = { uid: 'usr_alum_1', name: 'Alumna One', email: 'alum@scc.edu', role: 'alumni' };

    engine.upsertProfileRecord({ ...adminActor, isVerified: true, status: 'verified' }, false);
    engine.upsertProfileRecord(
      { ...alumActor, isVerified: true, status: 'verified', batch: '2022', course: 'BSIT' },
      false
    );

    const now = Date.now();
    const pinnedPost = engine.upsertPost(
      {
        id: 'post_pinned_1',
        authorId: adminActor.uid,
        authorName: adminActor.name,
        authorRole: 'admin',
        authorAvatar: '',
        postType: 'announcement',
        title: 'Official Pinned Notice',
        content: 'Always visible pinned notice.',
        visibility: 'alumni',
        isPinned: true,
        likes: [],
        hearts: [],
        comments: [],
        sharesCount: 0,
        createdAt: new Date(now - 10_000).toISOString()
      },
      adminActor
    );
    const postA = engine.upsertPost(
      {
        id: 'post_scrolled_1',
        authorId: alumActor.uid,
        authorName: alumActor.name,
        authorRole: 'alumni',
        authorAvatar: '',
        postType: 'update',
        title: 'First Scrolled Post',
        content: 'Already scrolled past this post.',
        visibility: 'alumni',
        likes: [],
        hearts: [],
        comments: [],
        sharesCount: 0,
        createdAt: new Date(now - 5_000).toISOString()
      },
      alumActor
    );
    const postB = engine.upsertPost(
      {
        id: 'post_unseen_2',
        authorId: alumActor.uid,
        authorName: alumActor.name,
        authorRole: 'alumni',
        authorAvatar: '',
        postType: 'update',
        title: 'Fresh Unseen Post',
        content: 'Not scrolled yet.',
        visibility: 'alumni',
        likes: [],
        hearts: [],
        comments: [],
        sharesCount: 0,
        createdAt: new Date(now - 1_000).toISOString()
      },
      alumActor
    );

    expect(pinnedPost.id).toBe('post_pinned_1');
    expect(postA.id).toBe('post_scrolled_1');
    expect(postB.id).toBe('post_unseen_2');

    const app = express();
    app.use(express.json());
    app.use(
      '/api',
      createPostModerationRouter({
        requireServerAuth: (_req, _res, next) => next(),
        requireRole: () => (_req, _res, next) => next(),
        verifyTokenOptional: () => alumActor,
        csrfSecret: 'test_secret_1234567890',
        engine
      })
    );

    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address() as AddressInfo;
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('excludes scrolled seenIds in POST /api/feed/query while preserving pinned announcements and showing all when seenIds is empty', async () => {
    const fullRes = await fetch(`${baseUrl}/api/feed/query`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ limit: 10 })
    });
    expect(fullRes.status).toBe(200);
    const fullData = await fullRes.json();
    expect(fullData.pinnedPosts.length).toBe(1);
    expect(fullData.posts.length).toBe(2);

    const scrolledPost = fullData.posts.find((p: any) => p.title === 'First Scrolled Post');
    const pinnedPost = fullData.pinnedPosts[0];
    expect(scrolledPost).toBeDefined();

    const filteredRes = await fetch(`${baseUrl}/api/feed/query`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        limit: 10,
        seenIds: [scrolledPost.id, pinnedPost.id]
      })
    });
    expect(filteredRes.status).toBe(200);
    const filteredData = await filteredRes.json();

    expect(filteredData.pinnedPosts.length).toBe(1);
    expect(filteredData.pinnedPosts[0].id).toBe(pinnedPost.id);
    expect(filteredData.posts.map((p: any) => p.title)).toEqual(['Fresh Unseen Post']);
  });
});
