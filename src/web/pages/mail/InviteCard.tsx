// Calendar invites: a card above the message with the event, Accept / Maybe / Decline (sends the
// organizer the same reply Gmail or Outlook would) and Add to calendar.
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarPlus, Check, CircleX, HelpCircle, MapPin, Repeat, UserRound, X } from 'lucide-react';
import { errorText, get, post } from '../../lib/api';
import { appVersion, haptic } from '../../lib/phone';
import { cn } from '../../lib/utils';
import { useToast } from '../../components/ui/overlay';
import type { IcsEvent, IcsTime, PartStat } from '../../../shared/ics';

interface InviteView {
  attachmentId: number;
  method: string;
  event: IcsEvent;
  me: string | null;
  myResponse: PartStat | null;
  canReply: boolean;
}

// Times with a zone show in this device's zone; all-day and floating times show as written.
function fmt(t: IcsTime, opts: Intl.DateTimeFormatOptions): string {
  return new Date(t.ms).toLocaleString(undefined, { ...opts, ...(t.allDay || t.floating ? { timeZone: 'UTC' } : {}) });
}

export function whenText(start: IcsTime | null, end: IcsTime | null): string {
  if (!start) return 'Time not given';
  const day: Intl.DateTimeFormatOptions = { weekday: 'short', month: 'short', day: 'numeric' };
  const time: Intl.DateTimeFormatOptions = { hour: 'numeric', minute: '2-digit' };
  if (start.allDay) {
    // DTEND of an all-day event is the day after it ends.
    const last = end && end.ms - start.ms > 86_400_000 ? { ...end, ms: end.ms - 86_400_000 } : null;
    return last ? `${fmt(start, day)} – ${fmt(last, day)} · All day` : `${fmt(start, day)} · All day`;
  }
  if (!end) return `${fmt(start, day)} · ${fmt(start, time)}`;
  const sameDay = fmt(start, { year: 'numeric', ...day }) === fmt(end, { year: 'numeric', ...day });
  return sameDay ? `${fmt(start, day)} · ${fmt(start, time)} – ${fmt(end, time)}` : `${fmt(start, { ...day, ...time })} – ${fmt(end, { ...day, ...time })}`;
}

const ANSWERS: { value: PartStat; label: string; Icon: typeof Check; on: string }[] = [
  { value: 'ACCEPTED', label: 'Accept', Icon: Check, on: 'bg-success-soft text-success ring-success/50' },
  { value: 'TENTATIVE', label: 'Maybe', Icon: HelpCircle, on: 'bg-warning-soft text-warning ring-warning/50' },
  { value: 'DECLINED', label: 'Decline', Icon: X, on: 'bg-danger-soft text-danger ring-danger/50' },
];

const DONE: Record<PartStat, string> = { ACCEPTED: 'Accepted', TENTATIVE: 'Answered maybe', DECLINED: 'Declined' };

const ANSWERED: Record<PartStat, string> = { ACCEPTED: 'You accepted', TENTATIVE: 'You answered maybe', DECLINED: 'You declined' };

const REPEATS: Record<string, string> = { DAILY: 'Repeats daily', WEEKLY: 'Repeats weekly', MONTHLY: 'Repeats monthly', YEARLY: 'Repeats yearly' };

// The app opens "Add to calendar" links in a Safari sheet from version 1.1 on; older builds would show
// the raw file, so the button waits for that build there.
const canAddToCalendar = (() => {
  const v = appVersion();
  return v === null || v >= 101;
})();

export function InviteCard({ messageId, phone }: { messageId: number; phone?: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [busy, setBusy] = useState<PartStat | 'link' | null>(null);
  const q = useQuery({ queryKey: ['invite', messageId], queryFn: () => get<InviteView>(`/messages/${messageId}/invite`), staleTime: 60_000, retry: false });
  if (!q.data) return null;
  const { event: ev, method, myResponse, canReply } = q.data;
  const cancelled = method === 'CANCEL' || ev.status === 'CANCELLED';

  const answer = async (value: PartStat) => {
    setBusy(value);
    haptic('selection');
    try {
      const r = await post<{ status: string; error?: string }>(`/messages/${messageId}/invite/reply`, { response: value });
      if (r.status === 'failed') toast.error(r.error ? `Not sent: ${r.error}` : 'Your answer was not sent.');
      else {
        haptic('success');
        toast.success(`${DONE[value]}. ${ev.organizer?.name || ev.organizer?.email || 'The organizer'} will get your answer.`);
      }
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setBusy(null);
      qc.invalidateQueries({ queryKey: ['invite', messageId] });
      qc.invalidateQueries({ queryKey: ['thread'] });
      qc.invalidateQueries({ queryKey: ['threads'] });
    }
  };

  const addToCalendar = async () => {
    setBusy('link');
    try {
      const { url } = await post<{ url: string }>(`/messages/${messageId}/invite/link`);
      if (/iPhone|iPad|AntonisMail\//.test(navigator.userAgent)) window.open(url, '_blank');
      else {
        const a = document.createElement('a');
        a.href = url;
        a.download = 'invite.ics';
        document.body.appendChild(a);
        a.click();
        a.remove();
      }
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  const start = ev.start;
  return (
    <div className={cn('mb-4 overflow-hidden rounded-xl border bg-surface', cancelled ? 'border-danger/40' : 'border-border')} data-testid="invite-card">
      {cancelled && (
        <div className="flex items-center gap-2 bg-danger-soft px-3.5 py-2 text-[13px] font-medium text-danger">
          <CircleX className="h-4 w-4" /> This event was cancelled
        </div>
      )}
      <div className="flex gap-3.5 p-3.5">
        <div className="flex h-14 w-12 shrink-0 flex-col overflow-hidden rounded-lg border border-border bg-bg text-center" aria-hidden>
          <span className="bg-danger py-0.5 text-[10.5px] font-semibold tracking-wide text-white uppercase">{start ? fmt(start, { month: 'short' }) : '—'}</span>
          <span className="flex flex-1 items-center justify-center text-[20px] leading-none font-semibold">{start ? fmt(start, { day: 'numeric' }) : '?'}</span>
        </div>
        <div className="min-w-0 flex-1">
          <div className={cn('font-semibold text-pretty', phone ? 'text-[17px]' : 'text-[15px]', cancelled && 'line-through decoration-danger/60')}>{ev.summary || 'Untitled event'}</div>
          <div className={cn('mt-0.5 text-muted', phone ? 'text-[15px]' : 'text-[13px]')}>{whenText(ev.start, ev.end)}</div>
          <div className={cn('mt-1.5 flex flex-col gap-1 text-muted', phone ? 'text-[14px]' : 'text-[12.5px]')}>
            {ev.location && (
              <span className="flex min-w-0 items-start gap-1.5">
                <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span className="min-w-0 break-words">{ev.location}</span>
              </span>
            )}
            {ev.organizer && (
              <span className="flex min-w-0 items-center gap-1.5">
                <UserRound className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">Organizer: {ev.organizer.name || ev.organizer.email}</span>
              </span>
            )}
            {REPEATS[ev.repeats] && (
              <span className="flex items-center gap-1.5">
                <Repeat className="h-3.5 w-3.5 shrink-0" />
                {REPEATS[ev.repeats]}
              </span>
            )}
          </div>
        </div>
      </div>
      {(canReply || (canAddToCalendar && !cancelled)) && (
        <div className="flex flex-wrap items-center gap-2 border-t border-border px-3.5 py-2.5">
          {canReply &&
            ANSWERS.map(({ value, label, Icon, on }) => {
              const chosen = myResponse === value;
              return (
                <button
                  key={value}
                  type="button"
                  disabled={busy !== null}
                  onClick={() => answer(value)}
                  aria-pressed={chosen}
                  className={cn(
                    'flex items-center justify-center gap-1.5 rounded-full font-medium transition-colors disabled:opacity-60 [&>svg]:h-4 [&>svg]:w-4',
                    phone ? 'h-10 flex-1 px-3 text-[15px]' : 'h-8 px-3 text-[13px]',
                    chosen ? `${on} font-semibold ring-1 ring-inset` : 'bg-surface-2 text-fg hover:bg-surface-3',
                  )}
                >
                  <Icon />
                  {label}
                </button>
              );
            })}
          {canAddToCalendar && !cancelled && (
            <button
              type="button"
              disabled={busy !== null}
              onClick={addToCalendar}
              className={cn('flex items-center justify-center gap-1.5 rounded-full font-medium text-primary-text hover:bg-primary-soft disabled:opacity-60 [&>svg]:h-4 [&>svg]:w-4', phone ? 'h-10 w-full px-3 text-[15px]' : 'ml-auto h-8 px-3 text-[13px]')}
            >
              <CalendarPlus />
              Add to calendar
            </button>
          )}
        </div>
      )}
      {myResponse && canReply && (
        <div className="border-t border-border px-3.5 py-2 text-[12.5px] text-muted">
          <b className="text-fg">{ANSWERED[myResponse]}</b>. You can change your answer any time.
        </div>
      )}
    </div>
  );
}
