// Instant start in the iPhone app: the session, the inbox list and the mailboxes are kept on the
// phone (in the app's private storage) and shown at once on the next launch, then refreshed from the
// server straight away. Only in the app (inApp): a shared browser keeps nothing. Signing out clears it.
import type { InfiniteData, QueryClient, QueryKey } from '@tanstack/react-query';
import { inApp } from './phone';
import { storageGet, storageSet } from './utils';
import type { Session } from './types';

const KEY = 'oi.cache.v1';
const MAX_LISTS = 4;

interface Saved {
  v: 1;
  user: number;
  entries: [QueryKey, unknown][];
}

export function restoreCache(qc: QueryClient): void {
  if (!inApp) return;
  const saved = storageGet<Saved | null>(KEY, null);
  if (!saved || saved.v !== 1) return;
  // updatedAt 1: shown immediately, but stale, so every query refetches as soon as it's used.
  for (const [key, data] of saved.entries) qc.setQueryData(key, data, { updatedAt: 1 });
}

// Per-person things kept in this browser, dropped when the signed-in person changes.
const PERSONAL_KEYS = ['oi.unsubscribed'];

export function clearCache(): void {
  try {
    localStorage.removeItem(KEY);
    for (const k of PERSONAL_KEYS) localStorage.removeItem(k);
  } catch {
    // storage unavailable
  }
}

function save(qc: QueryClient): void {
  const session = qc.getQueryData<Session>(['session']);
  if (!session?.user || session.user.mfaPending) return clearCache();
  const entries: [QueryKey, unknown][] = [[['session'], session]];
  const boxes = qc.getQueryData(['mailboxes']);
  if (boxes) entries.push([['mailboxes'], boxes]);
  // The first page of the most recently used lists (not search results).
  const lists = qc
    .getQueryCache()
    .findAll({ queryKey: ['threads'] })
    .filter((q) => q.queryKey[2] !== 'search' && q.state.status === 'success')
    .sort((a, b) => b.state.dataUpdatedAt - a.state.dataUpdatedAt)
    .slice(0, MAX_LISTS);
  for (const q of lists) {
    const data = q.state.data as InfiniteData<unknown, unknown>;
    entries.push([q.queryKey, { pages: data.pages.slice(0, 1), pageParams: data.pageParams.slice(0, 1) }]);
  }
  storageSet(KEY, { v: 1, user: session.user.id, entries } satisfies Saved);
}

// When the signed-in person changes (signed out, session expired, someone else signs in, or 2FA is
// still pending), drop everything the previous person loaded, in memory and on the device. Without
// this, the next person could briefly see the previous person's inbox. Runs everywhere, not only in
// the app.
export function watchSignedInUser(qc: QueryClient): void {
  let last: number | null | undefined = inApp ? (storageGet<Saved | null>(KEY, null)?.user ?? undefined) : undefined;
  qc.getQueryCache().subscribe((e) => {
    if (e.type !== 'updated' || e.action.type !== 'success' || e.query.queryKey[0] !== 'session') return;
    const u = (e.query.state.data as Session | undefined)?.user;
    const id = u && !u.mfaPending ? u.id : null;
    if (last !== undefined && id !== last) {
      clearCache();
      qc.removeQueries({ predicate: (q) => q.queryKey[0] !== 'session' });
    }
    last = id;
  });
}

export function persistCache(qc: QueryClient): void {
  if (!inApp) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  qc.getQueryCache().subscribe((e) => {
    if (e.type !== 'updated' || e.action.type !== 'success') return;
    clearTimeout(timer);
    timer = setTimeout(() => save(qc), 1000);
  });
  // iOS can kill the app at any time once it's in the background.
  document.addEventListener('visibilitychange', () => document.hidden && save(qc));
}
