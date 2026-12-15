// The mail list on phones, built like a native mail app: a large title that folds into the top bar,
// a search field, coloured avatars, swipe right to archive and left to delete (with Undo), long-press
// to select several, pull down to refresh, and a floating Compose button. Desktop uses ThreadList.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import {
  AlarmClock,
  Archive,
  CalendarClock,
  Hand,
  PenLine,
  ArrowLeft,
  Check,
  CircleCheck,
  Clock,
  Inbox,
  LayoutGrid,
  LoaderCircle,
  LogOut,
  Mail,
  MailOpen,
  Menu as MenuIcon,
  Monitor,
  Moon,
  OctagonAlert,
  Paperclip,
  RefreshCw,
  Search,
  SearchX,
  Settings,
  SquarePen,
  Star,
  Sun,
  Trash2,
  UserRound,
  X,
  Undo2,
  Bell,
  Bookmark,
  Folder,
} from 'lucide-react';
import { get, errorText } from '../../lib/api';
import { dateTime12, listDate } from '../../lib/format';
import { inboxUnread } from '../../lib/intercom';
import { ownAddresses, participantLabel, snoozePresets, VIEW_LABELS } from '../../lib/mail';
import { haptic } from '../../lib/phone';
import { useSession, useSignOut } from '../../lib/session';
import { useTheme, type Theme } from '../../lib/theme';
import { cn, storageGet, storageSet } from '../../lib/utils';
import { SaveSearchDialog } from './personal';
import { UNDO_CHOICES, setUndoSeconds, undoSeconds, type UndoSeconds } from '../../lib/undo';
import type { Mailbox, ThreadDetail, ThreadSummary } from '../../lib/types';
import { WalkieTalkie } from '../../components/WalkieTalkie';
import { Avatar, Skeleton } from '../../components/ui/misc';
import { Button } from '../../components/ui/button';
import { ConfirmDialog, useToast } from '../../components/ui/overlay';
import { folderTree, inboxColor, labelChip, labelDot } from './labels';
import { PhoneSheet, SheetItem } from './PhoneSheet';
import { EMPTY, EMPTY_DEFAULT } from './ThreadList';
import { useThreadActions, useThreads, useUndoMove, useUnreadDuplicates, type Action } from './data';
import { PickTimeDialog } from './PickTimeDialog';

const RECENT_KEY = 'oi.recentSearches';
const SWIPE_KEY = 'oi.swipe';

// What each swipe does, chosen in the account sheet and kept on this device.
export type SwipeKind = 'archive' | 'trash' | 'read' | 'snooze' | 'star' | 'none';
const SWIPE_DEFAULT: { right: SwipeKind; left: SwipeKind } = { right: 'archive', left: 'trash' };
const SWIPE_LABELS: Record<SwipeKind, string> = { archive: 'Archive', trash: 'Delete', read: 'Read / unread', snooze: 'Snooze', star: 'Star', none: 'Nothing' };
const STAR = 'fill-[oklch(0.78_0.16_78)] text-[oklch(0.78_0.16_78)]';

interface SwipeAction {
  label: string;
  icon: ReactNode;
  color: string;
  // The row snaps back instead of leaving the list (read/unread, star, snooze picker).
  stay?: boolean;
  run: () => void;
}

// One row that can be swiped sideways (pointer events with touch-action: pan-y, so vertical scrolling
// stays native) or long-pressed. The row slides out and folds away before the action runs.
function SwipeRow({
  left,
  right,
  disabled,
  onTap,
  onLongPress,
  onPress,
  children,
  className,
}: {
  left?: SwipeAction;
  right?: SwipeAction;
  disabled?: boolean;
  onTap: () => void;
  onLongPress: () => void;
  onPress?: () => void;
  children: ReactNode;
  className?: string;
}) {
  const outer = useRef<HTMLLIElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const [dir, setDir] = useState<0 | 1 | -1>(0);
  const [armed, setArmed] = useState(false);
  const g = useRef({ id: -1, x: 0, y: 0, dx: 0, mode: '' as '' | 'h' | 'v', timer: 0 as ReturnType<typeof setTimeout> | 0, longPressed: false, armed: false });

  const setX = (x: number, animate: boolean) => {
    const el = inner.current;
    if (!el) return;
    el.style.transition = animate ? 'transform 0.22s cubic-bezier(0.2, 0.8, 0.2, 1)' : 'none';
    el.style.transform = x ? `translate3d(${x}px,0,0)` : '';
  };
  const threshold = () => Math.min(130, (outer.current?.offsetWidth ?? 390) * 0.32);

  const finish = (action: SwipeAction, sign: 1 | -1) => {
    const o = outer.current;
    if (!o) return action.run();
    if (action.stay) {
      setX(0, true);
      setTimeout(() => setDir(0), 220);
      action.run();
      return;
    }
    setX(sign * o.offsetWidth, true);
    setTimeout(() => {
      o.style.height = `${o.offsetHeight}px`;
      o.style.transition = 'height 0.18s ease-out';
      requestAnimationFrame(() => (o.style.height = '0px'));
      setTimeout(action.run, 180);
    }, 200);
  };

  return (
    <li ref={outer} className={cn('relative overflow-hidden', className)}>
      {dir !== 0 && (
        <div
          className={cn('absolute inset-0 flex items-center px-6 text-white', dir > 0 ? 'justify-start' : 'justify-end')}
          style={{ background: (dir > 0 ? right : left)?.color }}
          aria-hidden
        >
          <span className={cn('flex items-center gap-2 text-[15px] font-semibold transition-transform duration-150 [&>svg]:h-[22px] [&>svg]:w-[22px]', armed ? 'scale-110' : 'scale-90 opacity-80')}>
            {(dir > 0 ? right : left)?.icon}
            {(dir > 0 ? right : left)?.label}
          </span>
        </div>
      )}
      <div
        ref={inner}
        className="relative bg-bg outline-none focus-visible:shadow-[inset_0_0_0_2px_var(--ring)]"
        style={{ touchAction: 'pan-y' }}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && e.target === e.currentTarget) onTap();
        }}
        onPointerDown={(e) => {
          if (e.pointerType === 'mouse' && e.button !== 0) return;
          const s = g.current;
          s.id = e.pointerId;
          s.x = e.clientX;
          s.y = e.clientY;
          s.dx = 0;
          s.mode = '';
          s.longPressed = false;
          s.armed = false;
          onPress?.();
          // Edge swipes belong to the system's back gesture.
          if (e.clientX < 24) s.mode = 'v';
          s.timer = setTimeout(() => {
            if (s.mode === '' && s.id !== -1) {
              s.longPressed = true;
              s.mode = 'v';
              haptic('medium');
              onLongPress();
            }
          }, 450);
        }}
        onPointerMove={(e) => {
          const s = g.current;
          if (e.pointerId !== s.id) return;
          const dx = e.clientX - s.x;
          const dy = e.clientY - s.y;
          if (s.mode === '') {
            if (Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy) * 1.2 && !disabled && (dx > 0 ? right : left)) {
              s.mode = 'h';
              clearTimeout(s.timer);
              (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
            } else if (Math.abs(dy) > 10 || Math.abs(dx) > 10) {
              s.mode = 'v';
              clearTimeout(s.timer);
            }
          }
          if (s.mode !== 'h') return;
          // Only directions that have an action; resistance past the threshold.
          const allowed = dx > 0 ? right : left;
          const raw = allowed ? dx : 0;
          s.dx = raw;
          setDir(raw > 0 ? 1 : raw < 0 ? -1 : 0);
          setX(raw, false);
          const on = Math.abs(raw) >= threshold();
          if (on !== s.armed) {
            s.armed = on;
            setArmed(on);
            if (on) haptic('light');
          }
        }}
        onPointerUp={(e) => {
          const s = g.current;
          if (e.pointerId !== s.id) return;
          clearTimeout(s.timer);
          s.id = -1;
          if (s.mode === 'h') {
            const action = s.dx > 0 ? right : left;
            if (action && Math.abs(s.dx) >= threshold()) finish(action, s.dx > 0 ? 1 : -1);
            else {
              setX(0, true);
              setTimeout(() => setDir(0), 220);
            }
            setArmed(false);
            return;
          }
          if (s.mode === '' && !s.longPressed) onTap();
        }}
        onPointerCancel={() => {
          const s = g.current;
          clearTimeout(s.timer);
          s.id = -1;
          if (s.mode === 'h') setX(0, true);
          setDir(0);
          setArmed(false);
        }}
        onContextMenu={(e) => e.preventDefault()}
      >
        {children}
      </div>
    </li>
  );
}

export function PhoneList({
  mailbox,
  view,
  query,
  mailboxes,
  onOpen,
  onSearch,
  onMenu,
  onCompose,
}: {
  mailbox: string;
  view: string;
  query: string;
  mailboxes: Mailbox[];
  onOpen: (t: ThreadSummary) => void;
  onSearch: (q: string) => void;
  onMenu: () => void;
  onCompose: () => void;
}) {
  const q = useThreads(mailbox, view, query);
  const act = useThreadActions();
  const undoMove = useUndoMove();
  const toast = useToast();
  const qc = useQueryClient();
  const { data: session } = useSession();
  const user = session?.user;
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [filter, setFilter] = useState<'all' | 'unread'>('all');
  const [scrolled, setScrolled] = useState(false);
  const [fabSmall, setFabSmall] = useState(false);
  const [searching, setSearching] = useState(false);
  const [account, setAccount] = useState(false);
  const [more, setMore] = useState(false);
  const [pull, setPull] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const sentinel = useRef<HTMLDivElement>(null);
  const lastTop = useRef(0);
  const pullStart = useRef<number | null>(null);

  const all = useMemo(() => q.data?.pages.flatMap((p) => p.threads) ?? [], [q.data]);
  const list = useMemo(() => (filter === 'unread' ? all.filter((t) => t.unreadCount > 0) : all), [all, filter]);
  const own = useMemo(() => ownAddresses(mailboxes), [mailboxes]);
  const labelsById = useMemo(() => new Map(mailboxes.flatMap((m) => m.labels.map((l) => [l.id, l] as const))), [mailboxes]);
  const selecting = selected.size > 0;

  useEffect(() => {
    setSelected(new Set());
    setFilter('all');
    scroller.current?.scrollTo({ top: 0 });
  }, [mailbox, view, query]);

  // Infinite scroll.
  useEffect(() => {
    const el = sentinel.current;
    if (!el) return;
    const io = new IntersectionObserver((entries) => {
      if (entries[0].isIntersecting && q.hasNextPage && !q.isFetchingNextPage) q.fetchNextPage();
    });
    io.observe(el);
    return () => io.disconnect();
  }, [q]);

  // Opening feels instant: the first conversations are loaded in the background, and any
  // conversation starts loading the moment a finger touches it.
  const prefetch = useCallback(
    (id: number) => qc.prefetchQuery({ queryKey: ['thread', id], queryFn: () => get<ThreadDetail>(`/threads/${id}`), staleTime: 30_000 }),
    [qc],
  );
  useEffect(() => {
    if (!all.length) return;
    const t = setTimeout(() => all.slice(0, 4).forEach((x) => x.messageCount > 0 && prefetch(x.id)), 600);
    return () => clearTimeout(t);
  }, [all, prefetch]);

  const title = view.startsWith('label-') ? (labelsById.get(Number(view.slice(6)))?.name ?? 'Label') : view === 'search' ? 'Search' : view === 'inbox' && mailbox === 'all' && mailboxes.length > 1 ? 'All inboxes' : (VIEW_LABELS[view] ?? view);
  const box = mailboxes.find((m) => String(m.id) === mailbox);
  const duplicates = useUnreadDuplicates(mailbox === 'all' ? mailboxes : undefined);
  const unread = mailbox === 'all' ? Math.max(0, mailboxes.reduce((n, m) => n + inboxUnread(m), 0) - duplicates) : box ? inboxUnread(box) : 0;
  const subtitle = view === 'search' ? `“${query}”` : [box?.address ?? (view !== 'inbox' && mailboxes.length > 1 ? 'All inboxes' : ''), view === 'inbox' && unread ? `${unread} unread` : ''].filter(Boolean).join(' · ');

  // Undo puts the conversations back in the folder they came from.
  const undoable = (ids: number[], action: Action, label: string) => {
    const undo = undoMove(ids);
    act(ids, action)
      .then(() => toast.success(label, { label: 'Undo', onClick: () => undo().catch(() => undefined) }))
      .catch((e) => toast.error(errorText(e)));
  };
  const [swipe, setSwipe] = useState(() => ({ ...SWIPE_DEFAULT, ...storageGet<Partial<typeof SWIPE_DEFAULT>>(SWIPE_KEY, {}) }));
  const [swipeSettings, setSwipeSettings] = useState(false);
  const [undoSettings, setUndoSettings] = useState(false);
  const [savingSearch, setSavingSearch] = useState(false);
  const [undoSecs, setUndoSecs] = useState<UndoSeconds>(undoSeconds);
  const [pickBulk, setPickBulk] = useState<number[] | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [snoozeFor, setSnoozeFor] = useState<number | null>(null);
  const [pickSnooze, setPickSnooze] = useState<number | null>(null);
  const swipeAction = (kind: SwipeKind, t: ThreadSummary): SwipeAction | undefined => {
    switch (kind) {
      case 'archive':
        return archiveLike(t);
      case 'trash':
        return deleteLike(t);
      case 'read':
        return {
          label: t.unreadCount > 0 ? 'Read' : 'Unread',
          icon: t.unreadCount > 0 ? <MailOpen /> : <Mail />,
          color: 'oklch(0.58 0.17 255)',
          stay: true,
          run: () => act([t.id], t.unreadCount > 0 ? 'read' : 'unread').catch(() => undefined),
        };
      case 'star':
        return { label: t.starred ? 'Unstar' : 'Star', icon: <Star />, color: 'oklch(0.75 0.16 78)', stay: true, run: () => act([t.id], t.starred ? 'unstar' : 'star').catch(() => undefined) };
      case 'snooze':
        return view === 'snoozed' ? undefined : { label: 'Snooze', icon: <AlarmClock />, color: 'oklch(0.62 0.15 60)', stay: true, run: () => setSnoozeFor(t.id) };
      default:
        return undefined;
    }
  };
  const snooze = (id: number, until: number) => {
    setSnoozeFor(null);
    setPickSnooze(null);
    act([id], 'snooze', { until })
      .then(() => toast.success(`Snoozed until ${listDate(until)}`, { label: 'Undo', onClick: () => act([id], 'unsnooze').catch(() => undefined) }))
      .catch((e) => toast.error(errorText(e)));
  };

  const archiveLike = (t: ThreadSummary): SwipeAction => {
    if (view === 'trash' || view === 'archive' || view === 'spam')
      return { label: view === 'spam' ? 'Not spam' : 'Inbox', icon: <Inbox />, color: 'var(--primary)', run: () => undoable([t.id], view === 'spam' ? 'notspam' : 'inbox', 'Moved to Inbox') };
    return { label: 'Archive', icon: <Archive />, color: 'oklch(0.6 0.15 150)', run: () => undoable([t.id], 'archive', 'Archived') };
  };
  const deleteLike = (t: ThreadSummary): SwipeAction | undefined =>
    view === 'trash' ? undefined : { label: 'Delete', icon: <Trash2 />, color: 'oklch(0.6 0.2 25)', run: () => undoable([t.id], 'trash', 'Moved to Trash') };

  const toggle = (id: number) => {
    haptic('selection');
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  };
  const bulk = (action: Action, label?: string, opts: Parameters<typeof act>[2] = {}) => {
    const ids = [...selected];
    setSelected(new Set());
    setMore(false);
    const undo = undoMove(ids);
    act(ids, action, opts)
      .then(() => label && toast.success(label, ['archive', 'trash', 'spam', 'snooze'].includes(action) ? { label: 'Undo', onClick: () => (action === 'snooze' ? act(ids, 'unsnooze') : undo()).catch(() => undefined) } : undefined))
      .catch((e) => toast.error(errorText(e)));
  };
  const selectedThreads = list.filter((t) => selected.has(t.id));
  const anyUnread = selectedThreads.some((t) => t.unreadCount > 0);
  const allStarred = selectedThreads.length > 0 && selectedThreads.every((t) => t.starred);

  const refresh = async () => {
    setRefreshing(true);
    haptic('light');
    await Promise.all([q.refetch(), qc.invalidateQueries({ queryKey: ['mailboxes'] })]).catch(() => undefined);
    setRefreshing(false);
  };

  const onScroll = () => {
    const top = scroller.current?.scrollTop ?? 0;
    setScrolled(top > 56);
    if (Math.abs(top - lastTop.current) > 6) {
      setFabSmall(top > lastTop.current && top > 80);
      lastTop.current = top;
    }
  };

  const iconBtn = 'grid h-11 w-11 shrink-0 place-items-center rounded-full text-fg active:bg-surface-2 [&>svg]:h-[22px] [&>svg]:w-[22px]';

  return (
    <div className="relative flex h-full min-h-0 flex-col bg-bg">
      {/* Top bar: menu, the title once the large one has scrolled away, account. Selection replaces it. */}
      <header className={cn('relative z-10 flex h-[52px] shrink-0 items-center gap-1 bg-bg px-1.5 transition-shadow', (scrolled || selecting) && 'shadow-[0_1px_0_var(--border)]')}>
        {selecting ? (
          <>
            <button type="button" className={iconBtn} onClick={() => setSelected(new Set())} aria-label="Cancel selection">
              <X />
            </button>
            <span className="min-w-0 flex-1 truncate pl-1 text-[17px] font-semibold tabular-nums">{selected.size} selected</span>
            <button type="button" className={iconBtn} onClick={() => bulk(view === 'archive' ? 'inbox' : 'archive', view === 'archive' ? 'Moved to Inbox' : 'Archived')} aria-label={view === 'archive' ? 'Move to Inbox' : 'Archive'}>
              {view === 'archive' ? <Inbox /> : <Archive />}
            </button>
            <button type="button" className={iconBtn} onClick={() => (view === 'trash' ? setConfirmDelete(true) : bulk('trash', 'Moved to Trash'))} aria-label={view === 'trash' ? 'Delete forever' : 'Delete'}>
              <Trash2 />
            </button>
            <button type="button" className={iconBtn} onClick={() => bulk(anyUnread ? 'read' : 'unread')} aria-label={anyUnread ? 'Mark read' : 'Mark unread'}>
              {anyUnread ? <MailOpen /> : <Mail />}
            </button>
            <button type="button" className={iconBtn} onClick={() => setMore(true)} aria-label="More actions">
              <span className="text-[22px] leading-none font-semibold tracking-[1px]">⋯</span>
            </button>
          </>
        ) : (
          <>
            <button type="button" className={iconBtn} onClick={onMenu} aria-label="Menu">
              <MenuIcon />
            </button>
            <div className={cn('min-w-0 flex-1 truncate text-center text-[17px] font-semibold transition-opacity duration-150', scrolled ? 'opacity-100' : 'opacity-0')}>{title}</div>
            <button type="button" className={cn(iconBtn, 'transition-opacity', scrolled ? 'opacity-100' : 'pointer-events-none opacity-0')} onClick={() => setSearching(true)} aria-label="Search" tabIndex={scrolled ? 0 : -1}>
              <Search />
            </button>
            <button type="button" className="grid h-11 w-11 shrink-0 place-items-center rounded-full" onClick={() => setAccount(true)} aria-label="Account">
              <Avatar name={user?.name ?? ''} address={user?.email ?? ''} size={32} />
            </button>
          </>
        )}
      </header>

      <div
        ref={scroller}
        className="phone-scroll min-h-0 flex-1"
        onScroll={onScroll}
        onTouchStart={(e) => {
          pullStart.current = (scroller.current?.scrollTop ?? 1) <= 0 && !refreshing ? e.touches[0].clientY : null;
        }}
        onTouchMove={(e) => {
          if (pullStart.current === null) return;
          const d = e.touches[0].clientY - pullStart.current;
          if (d <= 0 || (scroller.current?.scrollTop ?? 0) > 0) {
            if (pull) setPull(0);
            return;
          }
          const next = Math.min(110, d * 0.5);
          if (next >= 64 && pull < 64) haptic('light');
          setPull(next);
        }}
        onTouchEnd={() => {
          if (pull >= 64) refresh();
          pullStart.current = null;
          setPull(0);
        }}
      >
        {/* Pull to refresh */}
        <div className="flex justify-center overflow-hidden transition-[height] duration-200" style={{ height: refreshing ? 44 : pull, transitionDuration: pull ? '0s' : undefined }} aria-hidden={!refreshing}>
          <span className="mt-2.5 grid h-7 w-7 place-items-center rounded-full bg-surface shadow-card">
            <RefreshCw className={cn('h-4 w-4 text-primary-text', refreshing && 'animate-spin')} style={refreshing ? undefined : { transform: `rotate(${pull * 3}deg)`, opacity: Math.min(1, pull / 64) }} />
          </span>
        </div>

        {/* Large title, search field and filter */}
        <div className="px-4 pt-0.5 pb-2">
          <h1 className="truncate text-[32px] leading-[1.15] font-bold tracking-[-0.025em]" data-testid="phone-title">
            {title}
          </h1>
          {subtitle && (
            <div className="mt-0.5 flex items-center gap-2">
              <div className="min-w-0 flex-1 truncate text-[14px] text-muted">{subtitle}</div>
              {view === 'search' && query.trim() && (
                <button type="button" onClick={() => setSavingSearch(true)} className="flex h-8 shrink-0 items-center gap-1 rounded-full bg-surface-2 px-3 text-[14px] font-medium text-primary-text active:bg-surface-3">
                  <Bookmark className="h-3.5 w-3.5" />
                  Save
                </button>
              )}
            </div>
          )}
          <button
            type="button"
            onClick={() => setSearching(true)}
            className="mt-3 flex h-10 w-full items-center gap-2 rounded-xl bg-surface-3/70 px-3 text-left text-[16px] text-faint active:bg-surface-3"
            aria-label="Search mail"
          >
            <Search className="h-[18px] w-[18px] shrink-0" />
            <span className={cn('min-w-0 flex-1 truncate', query && 'text-fg')}>{query || 'Search mail'}</span>
            {query && (
              <span
                role="button"
                aria-label="Clear search"
                className="grid h-6 w-6 place-items-center rounded-full bg-faint/30 text-fg"
                onClick={(e) => {
                  e.stopPropagation();
                  onSearch('');
                }}
              >
                <X className="h-3.5 w-3.5" />
              </span>
            )}
          </button>
          {view !== 'search' && all.length > 0 && (
            <div className="mt-3 flex gap-2">
              {(
                [
                  ['all', 'All'],
                  ['unread', 'Unread'],
                ] as const
              ).map(([v, label]) => (
                <button
                  key={v}
                  type="button"
                  onClick={() => {
                    haptic('selection');
                    setFilter(v);
                  }}
                  className={cn('h-8 rounded-full px-3.5 text-[14px] font-medium transition-colors', filter === v ? 'bg-fg text-bg' : 'bg-surface text-muted shadow-[inset_0_0_0_1px_var(--border)]')}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
        </div>

        {q.isLoading ? (
          <div aria-label="Loading">
            {[0, 1, 2, 3, 4, 5, 6].map((i) => (
              <div key={i} className="flex gap-3 px-4 py-3">
                <Skeleton className="h-11 w-11 shrink-0 rounded-full" />
                <div className="flex flex-1 flex-col gap-2 pt-1">
                  <div className="flex gap-3">
                    <Skeleton className="h-3" style={{ width: `${30 + ((i * 17) % 30)}%` }} />
                    <div className="flex-1" />
                    <Skeleton className="h-3 w-10" />
                  </div>
                  <Skeleton className="h-3" style={{ width: `${55 + ((i * 13) % 35)}%` }} />
                  <Skeleton className="h-3 bg-surface-2" style={{ width: `${70 + ((i * 7) % 25)}%` }} />
                </div>
              </div>
            ))}
          </div>
        ) : q.isError && all.length === 0 ? (
          <div className="flex flex-col items-center px-8 pt-16 text-center" data-testid="list-error">
            <div className="mb-4 grid h-14 w-14 place-items-center rounded-2xl bg-danger-soft text-danger">
              <OctagonAlert className="h-6 w-6" />
            </div>
            <div className="text-[17px] font-semibold">Couldn’t load this list</div>
            <div className="mt-1 text-[15px] text-muted">Check your connection. Your mail is safe.</div>
            <Button size="lg" className="mt-5" icon={<RefreshCw className="h-4 w-4" />} onClick={() => q.refetch()}>
              Try again
            </Button>
          </div>
        ) : list.length === 0 ? (
          <div className="flex flex-col items-center px-8 pt-16 text-center">
            <div className={cn('mb-4 grid h-14 w-14 place-items-center rounded-2xl', view === 'inbox' ? 'bg-success-soft text-success' : 'bg-surface-2 text-muted')}>
              {view === 'search' ? <SearchX className="h-6 w-6" /> : view === 'inbox' ? <CircleCheck className="h-6 w-6" /> : <Inbox className="h-6 w-6" />}
            </div>
            <div className="text-[17px] font-semibold">{filter === 'unread' ? 'All read' : view === 'search' ? 'No results' : (EMPTY[view] ?? EMPTY_DEFAULT)[0]}</div>
            <div className="mt-1 max-w-[300px] text-[15px] text-muted">
              {filter === 'unread' ? 'Nothing unread here.' : view === 'search' ? 'Try fewer words, or add in:anywhere to look in Archive, Spam and Trash too.' : (EMPTY[view] ?? EMPTY_DEFAULT)[1]}
            </div>
          </div>
        ) : (
          <ul className="pb-28" data-testid="phone-list">
            {list.map((t) => {
              const isUnread = t.unreadCount > 0;
              const isSelected = selected.has(t.id);
              const people = view === 'sent' || view === 'drafts' || view === 'scheduled' ? participantLabel(t.participants, new Set()) : participantLabel(t.participants, own);
              const first = t.participants.find((p) => !own.has(p.address.toLowerCase())) ?? t.participants[0];
              const tbox = mailbox === 'all' && mailboxes.length > 1 ? mailboxes.find((m) => m.id === t.mailboxId) : undefined;
              const when = view === 'sent' && t.lastSentAt ? t.lastSentAt : view === 'snoozed' && t.snoozedUntil ? t.snoozedUntil : t.reminder ? t.reminder.at : t.lastMessageAt;
              return (
                <SwipeRow
                  key={t.id}
                  right={swipeAction(swipe.right, t)}
                  left={swipeAction(swipe.left, t)}
                  disabled={selecting}
                  onPress={() => t.messageCount > 0 && prefetch(t.id)}
                  onTap={() => (selecting ? toggle(t.id) : onOpen(t))}
                  onLongPress={() => toggle(t.id)}
                >
                  <div
                    className={cn(
                      'relative flex gap-3 py-3 pr-2 pl-4 transition-colors after:absolute after:right-0 after:bottom-0 after:left-[72px] after:h-px after:bg-border active:bg-surface-2',
                      isSelected && 'bg-primary-soft active:bg-primary-soft',
                    )}
                    data-testid="phone-row"
                  >
                    <button
                      type="button"
                      className="relative mt-0.5 shrink-0 self-start"
                      aria-label={isSelected ? 'Deselect' : 'Select'}
                      onPointerDown={(e) => e.stopPropagation()}
                      onPointerUp={(e) => e.stopPropagation()}
                      onClick={(e) => {
                        e.stopPropagation();
                        toggle(t.id);
                      }}
                    >
                      {isSelected ? (
                        <span className="grid h-11 w-11 place-items-center rounded-full bg-primary text-primary-fg">
                          <Check className="h-5 w-5" />
                        </span>
                      ) : (
                        <Avatar name={first?.name ?? ''} address={first?.address ?? ''} size={44} />
                      )}
                      {t.intercom && !isSelected && (
                        <span className="absolute -right-0.5 -bottom-0.5 grid h-[18px] w-[18px] place-items-center rounded-full bg-surface text-fg shadow-card" data-testid="intercom-tag">
                          <WalkieTalkie className="h-3 w-3" />
                        </span>
                      )}
                    </button>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className={cn('min-w-0 flex-1 truncate text-[16px] leading-[21px]', isUnread ? 'font-semibold text-fg' : 'font-normal text-fg/80')}>
                          {t.draftCount > 0 && <span className="font-semibold text-danger">Draft{people ? ', ' : ''}</span>}
                          {people || (t.draftCount ? '' : '(unknown)')}
                          {t.messageCount > 1 && <span className="ml-1.5 text-[13px] font-normal text-faint">{t.messageCount}</span>}
                        </span>
                        <span className={cn('shrink-0 text-[12px] tracking-[-0.01em] tabular-nums', isUnread ? 'font-semibold text-primary-text' : 'text-faint')}>
                          {view === 'snoozed' && <Clock className="mr-1 inline h-3 w-3 align-[-1px]" />}
                          {dateTime12(when)}
                        </span>
                      </div>
                      <div className="flex items-start gap-1.5">
                        <div className="min-w-0 flex-1">
                          <div className={cn('truncate text-[15px] leading-[20px]', isUnread ? 'font-semibold text-fg' : 'text-fg/80')}>{t.subject || '(no subject)'}</div>
                          {t.reminder ? (
                            <div className={cn('line-clamp-2 text-[14.5px] leading-[19px]', t.reminder.at <= Date.now() ? 'font-medium text-warning' : 'text-muted')} data-testid="reminder-note">
                              <Bell className="mr-1 inline h-3.5 w-3.5 align-[-2px]" />
                              {dateTime12(t.reminder.at)}
                              {t.reminder.note ? ` · ${t.reminder.note}` : ''}
                            </div>
                          ) : (
                            <div className="line-clamp-2 text-[14.5px] leading-[19px] text-muted">{t.snippet || ' '}</div>
                          )}
                        </div>
                        <button
                          type="button"
                          aria-label={t.starred ? 'Unstar' : 'Star'}
                          className="-mt-0.5 -mr-0.5 grid h-10 w-10 shrink-0 place-items-center rounded-full active:bg-surface-2"
                          onPointerDown={(e) => e.stopPropagation()}
                          onPointerUp={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation();
                            haptic('selection');
                            act([t.id], t.starred ? 'unstar' : 'star').catch(() => undefined);
                          }}
                        >
                          <Star className={cn('h-[19px] w-[19px]', t.starred ? STAR : 'text-faint/70')} />
                        </button>
                      </div>
                      {(tbox || t.labels.length > 0 || t.hasAttachments) && (
                        <div className="mt-1 flex min-w-0 flex-wrap items-center gap-1.5 pr-2">
                          {t.hasAttachments && (
                            <span className="inline-flex h-[22px] items-center gap-1 rounded-full border border-border px-2 text-[12px] text-muted">
                              <Paperclip className="h-3 w-3" /> Attachment
                            </span>
                          )}
                          {tbox &&
                            [tbox, ...(t.copies ?? []).map((c) => mailboxes.find((m) => m.id === c.mailboxId)).filter((m): m is Mailbox => !!m)].map((b) => (
                              <span key={b.id} className="label-chip inline-flex h-[22px] items-center gap-1.5 rounded-full px-2 text-[12px] font-medium" style={labelChip(inboxColor(mailboxes, b.id))} data-testid="inbox-tag">
                                <span className="h-1.5 w-1.5 rounded-full" style={labelDot(inboxColor(mailboxes, b.id))} />
                                {b.address.split('@')[0]}
                              </span>
                            ))}
                          {t.labels.slice(0, 3).map((id) => {
                            const l = labelsById.get(id);
                            return l ? (
                              <span key={id} className="label-chip inline-flex h-[22px] items-center rounded-full px-2 text-[12px] font-medium" style={labelChip(l.color)}>
                                {l.name}
                              </span>
                            ) : null;
                          })}
                        </div>
                      )}
                    </div>
                  </div>
                </SwipeRow>
              );
            })}
            <div ref={sentinel} className="h-6" />
            {q.isFetchingNextPage && (
              <div className="flex items-center justify-center gap-2 py-3 text-[14px] text-faint">
                <LoaderCircle className="h-4 w-4 animate-spin" />
                Loading more…
              </div>
            )}
          </ul>
        )}
      </div>

      {/* Compose: a large pill that shrinks to a round button while scrolling down. */}
      {!selecting && (
        <button
          type="button"
          onClick={() => {
            haptic('light');
            onCompose();
          }}
          aria-label="Compose"
          className={cn(
            'fixed right-4 z-20 flex h-14 items-center justify-center gap-2.5 rounded-2xl bg-primary text-primary-fg shadow-[0_8px_24px_-6px_color-mix(in_oklch,var(--primary)_60%,transparent),0_2px_6px_rgb(0_0_0/0.12)] transition-[width,padding] duration-200 active:scale-[0.97]',
            fabSmall ? 'w-14' : 'w-[136px] px-5',
          )}
          style={{ bottom: 'calc(env(safe-area-inset-bottom) + 18px)' }}
        >
          {view === 'intercom' ? <WalkieTalkie className="h-[22px] w-[22px] shrink-0" /> : <SquarePen className="h-[22px] w-[22px] shrink-0" />}
          {!fabSmall && <span className="text-[16px] font-semibold">{view === 'intercom' ? 'Intercom' : 'Compose'}</span>}
        </button>
      )}

      {searching && <PhoneSearch initial={query} onClose={() => setSearching(false)} onSearch={(text) => { setSearching(false); onSearch(text); }} />}
      <AccountSheet
        open={account}
        onClose={() => setAccount(false)}
        onSwipeSettings={() => {
          setAccount(false);
          setSwipeSettings(true);
        }}
        onUndoSettings={() => {
          setAccount(false);
          setUndoSettings(true);
        }}
      />
      <PhoneSheet open={undoSettings} onClose={() => setUndoSettings(false)} label="Undo send">
        <div className="px-5 pt-1 pb-1 text-[18px] font-semibold">Undo send</div>
        <div className="px-5 pb-3 text-[14px] text-muted">After you press Send, the message waits this long so you can take it back. Saved on this device.</div>
        <div className="flex flex-wrap gap-2 px-5 pb-5" role="radiogroup" aria-label="Undo send">
          {UNDO_CHOICES.map((n) => (
            <button
              key={n}
              type="button"
              role="radio"
              aria-checked={undoSecs === n}
              onClick={() => {
                haptic('selection');
                setUndoSecs(n);
                setUndoSeconds(n);
              }}
              className={cn('h-10 rounded-full px-4 text-[15px] font-medium transition-colors', undoSecs === n ? 'bg-primary text-primary-fg' : 'bg-surface-2 text-fg')}
            >
              {n} seconds
            </button>
          ))}
        </div>
      </PhoneSheet>
      <PhoneSheet open={swipeSettings} onClose={() => setSwipeSettings(false)} label="Swipe actions">
        <div className="px-5 pt-1 pb-1 text-[18px] font-semibold">Swipe actions</div>
        <div className="px-5 pb-3 text-[14px] text-muted">What happens when you swipe a conversation in a list. Saved on this device.</div>
        {(
          [
            ['right', 'Swipe right →'],
            ['left', '← Swipe left'],
          ] as const
        ).map(([side, label]) => (
          <div key={side} className="px-5 pb-4">
            <div className="pb-2 text-[14px] font-semibold">{label}</div>
            <div className="flex flex-wrap gap-2" role="radiogroup" aria-label={label}>
              {(Object.keys(SWIPE_LABELS) as SwipeKind[]).map((k) => (
                <button
                  key={k}
                  type="button"
                  role="radio"
                  aria-checked={swipe[side] === k}
                  onClick={() => {
                    haptic('selection');
                    const next = { ...swipe, [side]: k };
                    setSwipe(next);
                    storageSet(SWIPE_KEY, next);
                  }}
                  className={cn('h-10 rounded-full px-4 text-[15px] font-medium transition-colors', swipe[side] === k ? 'bg-primary text-primary-fg' : 'bg-surface-2 text-fg')}
                >
                  {SWIPE_LABELS[k]}
                </button>
              ))}
            </div>
          </div>
        ))}
      </PhoneSheet>
      <PhoneSheet open={snoozeFor !== null} onClose={() => setSnoozeFor(null)} label="Snooze until">
        <div className="px-5 pt-1 pb-2 text-[18px] font-semibold">Snooze until</div>
        {snoozePresets().map((p) => (
          <SheetItem key={p.label} icon={<AlarmClock />} onClick={() => snoozeFor !== null && snooze(snoozeFor, p.at)} hint={new Date(p.at).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' })}>
            {p.label}
          </SheetItem>
        ))}
        <SheetItem
          icon={<CalendarClock />}
          onClick={() => {
            setPickSnooze(snoozeFor);
            setSnoozeFor(null);
          }}
        >
          Pick date and time…
        </SheetItem>
        <div className="h-2" />
      </PhoneSheet>
      {/* Deleting from Trash can't be undone, so it asks first, like the conversation view. */}
      <ConfirmDialog
        open={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        icon={<Trash2 />}
        danger
        title={`Delete ${selected.size === 1 ? 'this conversation' : `${selected.size} conversations`} forever?`}
        confirmLabel="Delete forever"
        onConfirm={() => {
          setConfirmDelete(false);
          bulk('delete', 'Deleted forever');
        }}
      >
        This can't be undone.
      </ConfirmDialog>
      <PickTimeDialog
        open={pickSnooze !== null}
        onClose={() => setPickSnooze(null)}
        title="Snooze until"
        description="The conversation leaves the inbox and comes back at this time."
        confirmLabel="Snooze"
        onPick={(at) => pickSnooze !== null && snooze(pickSnooze, at)}
      />
      <SaveSearchDialog open={savingSearch} onClose={() => setSavingSearch(false)} query={query} />
      <PickTimeDialog
        open={pickBulk !== null}
        onClose={() => setPickBulk(null)}
        title="Snooze until"
        description={pickBulk?.length === 1 ? 'The conversation leaves the inbox and comes back at this time.' : 'The conversations leave the inbox and come back at this time.'}
        confirmLabel="Snooze"
        onPick={(at) => {
          const ids = pickBulk ?? [];
          setPickBulk(null);
          setSelected(new Set());
          act(ids, 'snooze', { until: at })
            .then(() => toast.success(`Snoozed until ${new Date(at).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}`, { label: 'Undo', onClick: () => act(ids, 'unsnooze') }))
            .catch((e) => toast.error(errorText(e)));
        }}
      />
      <PhoneSheet open={more} onClose={() => setMore(false)} label="More actions">
        <SheetItem icon={<Star className={allStarred ? STAR : undefined} />} onClick={() => bulk(allStarred ? 'unstar' : 'star')}>
          {allStarred ? 'Unstar' : 'Star'}
        </SheetItem>
        <SheetItem icon={anyUnread ? <MailOpen /> : <Mail />} onClick={() => bulk(anyUnread ? 'read' : 'unread')}>
          {anyUnread ? 'Mark as read' : 'Mark as unread'}
        </SheetItem>
        {view !== 'inbox' && (
          <SheetItem icon={<Inbox />} onClick={() => bulk('inbox', 'Moved to Inbox')}>
            Move to Inbox
          </SheetItem>
        )}
        {view === 'spam' ? (
          <SheetItem icon={<Inbox />} onClick={() => bulk('notspam', 'Moved to Inbox')}>
            Not spam
          </SheetItem>
        ) : (
          <SheetItem icon={<OctagonAlert />} onClick={() => bulk('spam', 'Marked as spam')}>
            Report spam
          </SheetItem>
        )}
        {mailboxes.some((m) => m.labels.some((l) => l.kind === 'folder')) && (
          <>
            <div className="mx-5 my-1 h-px bg-border" />
            <div className="px-5 pt-2 pb-1 text-[13px] font-medium text-faint">Move to folder</div>
            {mailboxes.flatMap((box) =>
              folderTree(box.labels).map(({ folder: f, depth }) => (
                <SheetItem key={f.id} icon={<Folder />} onClick={() => bulk('move', `Moved to ${f.name}`, { labelId: f.id })} hint={mailboxes.length > 1 ? box.address.split('@')[0] : undefined}>
                  <span style={depth ? { paddingLeft: depth * 14 } : undefined}>{f.name}</span>
                </SheetItem>
              )),
            )}
          </>
        )}
        <div className="mx-5 my-1 h-px bg-border" />
        <div className="px-5 pt-2 pb-1 text-[13px] font-medium text-faint">Snooze until</div>
        {snoozePresets().map((p) => (
          <SheetItem key={p.label} icon={<AlarmClock />} onClick={() => bulk('snooze', 'Snoozed', { until: p.at })} hint={new Date(p.at).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' })}>
            {p.label}
          </SheetItem>
        ))}
        <SheetItem
          icon={<CalendarClock />}
          onClick={() => {
            setPickBulk([...selected]);
            setMore(false);
          }}
        >
          Pick date and time…
        </SheetItem>
        <div className="h-2" />
      </PhoneSheet>
    </div>
  );
}

// Full-screen search: recent searches and handy filters, the keyboard up at once.
function PhoneSearch({ initial, onClose, onSearch }: { initial: string; onClose: () => void; onSearch: (q: string) => void }) {
  const [text, setText] = useState(initial);
  const [recent, setRecent] = useState<string[]>(() => storageGet(RECENT_KEY, []));
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    input.current?.focus();
  }, []);
  const run = (value: string) => {
    const t = value.trim();
    if (t) {
      const next = [t, ...recent.filter((r) => r !== t)].slice(0, 8);
      setRecent(next);
      storageSet(RECENT_KEY, next);
    }
    onSearch(t);
  };
  const chips: [string, string][] = [
    ['is:unread', 'Unread'],
    ['has:attachment', 'Attachments'],
    ['in:anywhere', 'Everywhere'],
    ['from:', 'From…'],
    ['subject:', 'Subject…'],
  ];
  return (
    <div className="fixed inset-0 z-40 flex flex-col bg-bg animate-fade-in" style={{ paddingTop: 'env(safe-area-inset-top)' }} role="dialog" aria-label="Search">
      <form
        className="flex h-[56px] shrink-0 items-center gap-1 px-1.5"
        onSubmit={(e) => {
          e.preventDefault();
          run(text);
        }}
      >
        <button type="button" onClick={onClose} className="grid h-11 w-11 shrink-0 place-items-center rounded-full active:bg-surface-2" aria-label="Back">
          <ArrowLeft className="h-[22px] w-[22px]" />
        </button>
        <div className="flex h-10 min-w-0 flex-1 items-center gap-2 rounded-xl bg-surface-3/70 px-3">
          <Search className="h-[18px] w-[18px] shrink-0 text-faint" />
          <input
            ref={input}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Search mail"
            aria-label="Search mail"
            enterKeyHint="search"
            autoCapitalize="off"
            autoCorrect="off"
            className="h-full min-w-0 flex-1 bg-transparent text-[16px] outline-none placeholder:text-faint"
          />
          {text && (
            <button type="button" onClick={() => { setText(''); input.current?.focus(); }} className="grid h-6 w-6 place-items-center rounded-full bg-faint/30" aria-label="Clear">
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </form>
      <div className="phone-scroll min-h-0 flex-1 pb-6">
        <div className="flex flex-wrap gap-2 px-4 pt-2 pb-3">
          {chips.map(([op, label]) => (
            <button
              key={op}
              type="button"
              onClick={() => {
                haptic('selection');
                const next = `${text.trim() ? `${text.trim()} ` : ''}${op}`;
                if (op.endsWith(':')) {
                  setText(next);
                  input.current?.focus();
                } else run(next);
              }}
              className="h-9 rounded-full bg-surface px-3.5 text-[14px] font-medium text-fg shadow-[inset_0_0_0_1px_var(--border)] active:bg-surface-2"
            >
              {label}
            </button>
          ))}
        </div>
        {recent.length > 0 && (
          <>
            <div className="flex items-center px-4 pt-3 pb-1">
              <span className="flex-1 text-[13px] font-semibold tracking-wide text-faint uppercase">Recent</span>
              <button
                type="button"
                className="text-[14px] font-medium text-primary-text"
                onClick={() => {
                  setRecent([]);
                  storageSet(RECENT_KEY, []);
                }}
              >
                Clear
              </button>
            </div>
            {recent.map((r) => (
              <button key={r} type="button" onClick={() => run(r)} className="flex h-12 w-full items-center gap-3.5 px-4 text-left text-[16px] active:bg-surface-2">
                <Clock className="h-[18px] w-[18px] shrink-0 text-faint" />
                <span className="min-w-0 flex-1 truncate">{r}</span>
              </button>
            ))}
          </>
        )}
      </div>
    </div>
  );
}

// The account sheet behind the avatar: who's signed in, settings, Admin, theme and sign out.
function AccountSheet({ open, onClose, onSwipeSettings, onUndoSettings }: { open: boolean; onClose: () => void; onSwipeSettings: () => void; onUndoSettings: () => void }) {
  const { data: session } = useSession();
  const user = session?.user;
  const navigate = useNavigate();
  const toast = useToast();
  const signOut = useSignOut();
  const [theme, setTheme] = useTheme();
  const isAdmin = user?.role === 'owner' || user?.role === 'admin';
  const go = (to: string) => {
    onClose();
    navigate(to);
  };
  const themes: { value: Theme; label: string; Icon: typeof Sun }[] = [
    { value: 'light', label: 'Light', Icon: Sun },
    { value: 'dark', label: 'Dark', Icon: Moon },
    { value: 'system', label: 'Auto', Icon: Monitor },
  ];
  return (
    <PhoneSheet open={open} onClose={onClose} label="Account">
      <div className="flex items-center gap-3.5 px-5 pt-2 pb-4">
        <Avatar name={user?.name ?? ''} address={user?.email ?? ''} size={52} />
        <div className="min-w-0">
          <div className="truncate text-[18px] font-semibold">{user?.name}</div>
          <div className="truncate text-[14px] text-muted">{user?.email}</div>
        </div>
      </div>
      <div className="mx-4 mb-2 grid grid-cols-3 gap-1 rounded-xl bg-surface-2 p-1" role="radiogroup" aria-label="Theme">
        {themes.map(({ value, label, Icon }) => (
          <button
            key={value}
            type="button"
            role="radio"
            aria-checked={theme === value}
            onClick={() => {
              haptic('selection');
              setTheme(value);
            }}
            className={cn('flex h-10 items-center justify-center gap-1.5 rounded-[9px] text-[14px] font-medium', theme === value ? 'bg-surface text-fg shadow-card' : 'text-muted')}
          >
            <Icon className="h-4 w-4" />
            {label}
          </button>
        ))}
      </div>
      <SheetItem icon={<UserRound />} onClick={() => go('/settings/profile')}>
        Account and security
      </SheetItem>
      <SheetItem icon={<PenLine />} onClick={() => go('/settings/signature')}>
        Signature
      </SheetItem>
      <SheetItem icon={<Hand />} onClick={onSwipeSettings}>
        Swipe actions
      </SheetItem>
      <SheetItem icon={<Undo2 />} onClick={onUndoSettings} hint={`${undoSeconds()} s`}>
        Undo send
      </SheetItem>
      <SheetItem icon={<Settings />} onClick={() => go('/settings/auto-reply')}>
        Mail settings
      </SheetItem>
      {isAdmin && (
        <SheetItem icon={<LayoutGrid />} onClick={() => go('/admin')}>
          Admin
        </SheetItem>
      )}
      <div className="mx-5 my-1 h-px bg-border" />
      <SheetItem
        icon={<LogOut />}
        danger
        onClick={() => {
          onClose();
          signOut().catch((e) => toast.error(errorText(e)));
        }}
      >
        Sign out
      </SheetItem>
      <div className="px-5 pt-2 pb-1 text-[12px] text-faint">OpenInbox {session?.version}</div>
    </PhoneSheet>
  );
}
