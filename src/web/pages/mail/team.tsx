// Team features in the conversation view: who else is looking at or replying to it (shared inboxes),
// and its history. Server: src/worker/routes/team.ts.
import { useEffect, useSyncExternalStore } from 'react';
import { useNavigate } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { Eye, History, PenLine } from 'lucide-react';
import { del, get, post } from '../../lib/api';
import { dateTime12, fullDate, listDate, timeAgo } from '../../lib/format';
import { cn } from '../../lib/utils';
import { Button } from '../../components/ui/button';
import { Dialog } from '../../components/ui/overlay';

interface Presence {
  userId: number;
  name: string;
  kind: 'viewing' | 'replying';
  at: number;
}

// Conversations with a reply open in a full-screen composer (phones), outside the conversation view.
let replyingThreads = new Set<number>();
const replyingListeners = new Set<() => void>();
export function setReplyingThreads(ids: number[]): void {
  const next = new Set(ids);
  if (next.size === replyingThreads.size && [...next].every((x) => replyingThreads.has(x))) return;
  replyingThreads = next;
  for (const l of replyingListeners) l();
}
export function useReplyingElsewhere(threadId: number): boolean {
  return useSyncExternalStore(
    (l) => {
      replyingListeners.add(l);
      return () => replyingListeners.delete(l);
    },
    () => replyingThreads.has(threadId),
  );
}

// Tells the server this person is looking at (or replying to) a shared conversation, every 20 seconds
// while the tab is visible, and lists the others doing the same.
export function usePresence(threadId: number, enabled: boolean, replying: boolean) {
  useEffect(() => {
    if (!enabled) return;
    const kind = replying ? 'replying' : 'viewing';
    const ping = () => {
      if (!document.hidden) post(`/threads/${threadId}/presence`, { kind }).catch(() => undefined);
    };
    ping();
    const timer = setInterval(ping, 20_000);
    document.addEventListener('visibilitychange', ping);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', ping);
    };
  }, [threadId, enabled, replying]);
  useEffect(() => {
    if (!enabled) return;
    return () => {
      del(`/threads/${threadId}/presence`).catch(() => undefined);
    };
  }, [threadId, enabled]);
  return useQuery({
    queryKey: ['presence', threadId],
    queryFn: () => get<Presence[]>(`/threads/${threadId}/presence`),
    enabled,
    refetchInterval: 15_000,
    staleTime: 10_000,
  });
}

const names = (list: Presence[]) => (list.length === 1 ? list[0].name : `${list.slice(0, -1).map((p) => p.name).join(', ')} and ${list[list.length - 1].name}`);

export function PresenceBanner({ others, replying, phone }: { others: Presence[] | undefined; replying: boolean; phone?: boolean }) {
  if (!others?.length) return null;
  const writers = others.filter((p) => p.kind === 'replying');
  const viewers = others.filter((p) => p.kind === 'viewing');
  if (writers.length)
    return (
      <div className={cn('mb-3 flex items-center gap-2.5 rounded-xl border border-warning/40 bg-warning-soft px-3.5 py-2.5 text-warning', phone ? 'mx-4 text-[15px]' : 'text-[13px]')} role="status" data-testid="presence">
        <PenLine className="h-4 w-4 shrink-0" />
        <span className="font-medium">
          {names(writers)} {writers.length === 1 ? 'is' : 'are'} writing a reply to this conversation{replying ? ', so check before you send yours.' : '.'}
        </span>
      </div>
    );
  return (
    <div className={cn('mb-3 flex items-center gap-2.5 px-1 text-muted', phone ? 'mx-4 text-[14px]' : 'text-[12.5px]')} role="status" data-testid="presence">
      <Eye className="h-3.5 w-3.5 shrink-0" />
      {names(viewers)} {viewers.length === 1 ? 'is' : 'are'} also looking at this.
    </div>
  );
}

interface HistoryEvent {
  id: number;
  userId: number | null;
  name: string;
  action: string;
  details: string;
  at: number;
}

const ACTION_TEXT: Record<string, (d: string) => string> = {
  opened: () => 'opened it',
  replied: () => 'replied',
  forwarded: () => 'forwarded it',
  sent: () => 'sent a message',
  printed: () => 'printed it',
  scheduled: () => 'scheduled a message',
  archive: () => 'archived it',
  inbox: () => 'moved it to the Inbox',
  trash: () => 'moved it to Trash',
  spam: () => 'reported it as spam',
  notspam: () => 'marked it as not spam',
  unread: () => 'marked it unread',
  star: () => 'starred it',
  unstar: () => 'removed the star',
  snooze: (d) => (d ? `snoozed it until ${fullDate(Date.parse(d))}` : 'snoozed it'),
  unsnooze: () => 'unsnoozed it',
  label: (d) => `added the label “${d}”`,
  unlabel: (d) => `removed the label “${d}”`,
  assign: (d) => `assigned it to ${d}`,
  unassign: () => 'unassigned it',
  note: () => 'added an internal note',
  field: (d) => `set ${d}`,
  linked: (d) => `linked it to “${d}”`,
  unlinked: (d) => `unlinked “${d}”`,
};

export function HistoryDialog({ open, onClose, threadId }: { open: boolean; onClose: () => void; threadId: number }) {
  const navigate = useNavigate();
  const q = useQuery({
    queryKey: ['history', threadId],
    queryFn: () =>
      get<{
        events: HistoryEvent[];
        correspondence: { address: string; name: string | null; conversations: number; lastAt: number | null }[];
        earlier?: { messageId: number; threadId: number; subject: string; at: number; direction: string; from: string }[];
      }>(`/threads/${threadId}/history`),
    enabled: open,
    staleTime: 0,
  });
  return (
    <Dialog open={open} onClose={onClose} title="History" description="What happened to this conversation, newest first." icon={<History />} size="md" footer={<Button onClick={onClose}>Close</Button>}>
      <div className="space-y-4">
        {q.data?.correspondence.some((c) => c.conversations > 0) && (
          <div className="rounded-lg bg-surface-2 px-3.5 py-2.5 text-[13px]">
            {q.data.correspondence
              .filter((c) => c.conversations > 0)
              .map((c) => (
                <div key={c.address}>
                  <b>{c.name || c.address}</b>: {c.conversations} earlier conversation{c.conversations === 1 ? '' : 's'}
                  {c.lastAt ? `, the last on ${listDate(c.lastAt)}` : ''}.{' '}
                  <a className="text-primary-text underline" href={`/mail/all/search?q=${encodeURIComponent(`from:${c.address} in:anywhere`)}`}>
                    Show them
                  </a>
                </div>
              ))}
          </div>
        )}
        {!!q.data?.earlier?.length && (
          <div data-testid="history-earlier">
            <div className="mb-1.5 text-[12.5px] font-medium text-muted">Earlier emails with them</div>
            <div className="overflow-hidden rounded-lg border border-border">
              {q.data.earlier.map((e) => (
                <button
                  key={e.messageId}
                  type="button"
                  onClick={() => {
                    onClose();
                    navigate(`/mail/all/allmail/${e.threadId}`);
                  }}
                  className="flex w-full items-center gap-2.5 border-b border-border px-3 py-2 text-left last:border-b-0 hover:bg-surface-2"
                >
                  <span className={cn('shrink-0 rounded-[5px] px-1.5 py-px text-[10.5px] font-medium', e.direction === 'in' ? 'bg-primary-soft text-primary-text' : 'bg-surface-2 text-muted')}>{e.direction === 'in' ? 'In' : 'Out'}</span>
                  <span className="min-w-0 flex-1 truncate text-[13px]">{e.subject || '(no subject)'}</span>
                  <span className="shrink-0 text-[12px] text-faint tabular-nums">{dateTime12(e.at)}</span>
                </button>
              ))}
            </div>
          </div>
        )}
        {q.isLoading && <div className="text-[13px] text-muted">Loading…</div>}
        {q.data?.events.length === 0 && <div className="text-[13px] text-muted">Nothing recorded yet. From now on, opening, replying, moving, labels and more show up here.</div>}
        <ol className="relative space-y-3 border-l border-border pl-4" data-testid="history">
          {q.data?.events.map((e) => (
            <li key={e.id} className="relative">
              <span className="absolute top-1.5 -left-[21px] h-2 w-2 rounded-full bg-primary" aria-hidden />
              <div className="text-[13.5px]">
                <b>{e.name}</b> {(ACTION_TEXT[e.action] ?? (() => e.action))(e.details)}
              </div>
              <div className="text-[12px] text-faint" title={fullDate(e.at)}>
                {fullDate(e.at)} · {timeAgo(e.at)}
              </div>
            </li>
          ))}
        </ol>
      </div>
    </Dialog>
  );
}
