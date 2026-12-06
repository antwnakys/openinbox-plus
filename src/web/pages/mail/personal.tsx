// Per-person tools in the mail screens: reminders with a note, saved searches, and "Attach from
// email" in the composer. The server side is src/worker/routes/personal.ts.
import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell, BellRing, Check, FileText, Pencil, Search, Trash2 } from 'lucide-react';
import { del, errorText, get, patch, post } from '../../lib/api';
import { bytes, listDate } from '../../lib/format';
import { snoozePresets } from '../../lib/mail';
import { cn } from '../../lib/utils';
import { Button } from '../../components/ui/button';
import { Field, Input, Textarea } from '../../components/ui/form';
import { Dialog, useToast } from '../../components/ui/overlay';

export interface SavedSearch {
  id: number;
  name: string;
  query: string;
}

export interface Reminder {
  id: number;
  threadId: number;
  messageId: number | null;
  at: number;
  note: string;
  subject?: string;
  mailboxId?: number;
}

export interface PickableAttachment {
  id: number;
  filename: string | null;
  contentType: string;
  size: number;
  messageId: number;
  subject: string;
  from: string;
  sentAt: number;
  mailboxId: number;
}

export function useSavedSearches() {
  return useQuery({ queryKey: ['saved-searches'], queryFn: () => get<SavedSearch[]>('/saved-searches'), staleTime: 5 * 60_000 });
}

// Every open reminder of the signed-in person; checked each minute so due ones show up by themselves.
export function useReminders() {
  return useQuery({ queryKey: ['reminders'], queryFn: () => get<Reminder[]>('/reminders'), staleTime: 30_000, refetchInterval: 60_000 });
}

export function dueCount(reminders: Reminder[] | undefined, mailboxIds?: number[], now = Date.now()): number {
  return (reminders ?? []).filter((r) => r.at <= now && (!mailboxIds || (r.mailboxId !== undefined && mailboxIds.includes(r.mailboxId)))).length;
}

function invalidateReminders(qc: ReturnType<typeof useQueryClient>, threadId?: number) {
  qc.invalidateQueries({ queryKey: ['reminders'] });
  qc.invalidateQueries({ queryKey: ['threads'] });
  if (threadId) qc.invalidateQueries({ queryKey: ['thread-reminders', threadId] });
}

// "Fri, Nov 13, 8:00 AM": the year only when it isn't this year.
const whenShort = (ms: number) =>
  new Date(ms).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', ...(new Date(ms).getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}) });

const pad = (n: number) => String(n).padStart(2, '0');
const localDate = (ms: number) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const localTime = (ms: number) => {
  const d = new Date(ms);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

// New or edited reminder: a quick time (or any date and time) plus a note.
export function RemindDialog({ open, onClose, threadId, messageId, existing }: { open: boolean; onClose: () => void; threadId: number; messageId?: number; existing?: Reminder }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [date, setDate] = useState('');
  const [time, setTime] = useState('09:00');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!open) return;
    const start = existing?.at ?? snoozePresets()[1].at;
    setDate(localDate(start));
    setTime(localTime(start));
    setNote(existing?.note ?? '');
  }, [open, existing]);
  const at = date && time ? new Date(`${date}T${time}`).getTime() : NaN;
  const valid = Number.isFinite(at) && (existing ? true : at > Date.now());
  const save = async () => {
    setBusy(true);
    try {
      if (existing) await patch(`/reminders/${existing.id}`, { at, note });
      else await post(`/threads/${threadId}/reminders`, { at, note, ...(messageId ? { messageId } : {}) });
      invalidateReminders(qc, threadId);
      toast.success(`Reminder set for ${whenShort(at)}`);
      onClose();
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={existing ? 'Edit reminder' : 'Remind me'}
      description="The mail stays where it is. When it's time, it shows up in Reminders with your note."
      size="sm"
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={!valid} loading={busy} onClick={save}>
            {existing ? 'Save' : 'Set reminder'}
          </Button>
        </>
      }
    >
      <div className="space-y-3.5">
        <div className="flex flex-wrap gap-1.5">
          {snoozePresets().map((p) => (
            <button
              key={p.label}
              type="button"
              onClick={() => {
                setDate(localDate(p.at));
                setTime(localTime(p.at));
              }}
              className={cn('h-8 rounded-full border px-3 text-[13px] font-medium transition-colors', Math.abs(at - p.at) < 60_000 ? 'border-primary bg-primary-soft text-primary-text' : 'border-border text-muted hover:bg-surface-2 hover:text-fg')}
            >
              {p.label}
            </button>
          ))}
        </div>
        <div className="grid grid-cols-[1fr_120px] gap-2.5">
          <Field label="Date">
            <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} aria-label="Date" />
          </Field>
          <Field label="Time">
            <Input type="time" value={time} onChange={(e) => setTime(e.target.value)} aria-label="Time" />
          </Field>
        </div>
        <Field label="Note">
          <Textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} rows={3} placeholder="Chase this invoice" aria-label="Note" />
        </Field>
        {date && time && !valid && <p className="text-xs text-danger">Pick a time in the future.</p>}
      </div>
    </Dialog>
  );
}

// This person's reminders on one conversation, above the messages.
export function ThreadReminders({ threadId, phone }: { threadId: number; phone?: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['thread-reminders', threadId], queryFn: () => get<Reminder[]>(`/threads/${threadId}/reminders`), staleTime: 30_000 });
  const [editing, setEditing] = useState<Reminder | null>(null);
  if (!q.data?.length) return null;
  const act = async (r: Reminder, what: 'done' | 'delete') => {
    try {
      if (what === 'done') await patch(`/reminders/${r.id}`, { done: true });
      else await del(`/reminders/${r.id}`);
      invalidateReminders(qc, threadId);
      toast.success(what === 'done' ? 'Reminder done' : 'Reminder deleted');
    } catch (e) {
      toast.error(errorText(e));
    }
  };
  return (
    <div className="mb-3 flex flex-col gap-2" data-testid="thread-reminders">
      {q.data.map((r) => {
        const due = r.at <= Date.now();
        const buttons = (
          <div className={cn('flex shrink-0 items-center gap-1', phone && '-ml-2 mt-1.5')}>
            <Button size="xs" variant="ghost" icon={<Check className="h-3.5 w-3.5" />} onClick={() => act(r, 'done')}>
              Done
            </Button>
            <Button size="xs" variant="ghost" icon={<Pencil className="h-3.5 w-3.5" />} aria-label="Edit reminder" onClick={() => setEditing(r)}>
              {phone ? 'Edit' : null}
            </Button>
            <Button size="xs" variant="ghost" icon={<Trash2 className="h-3.5 w-3.5" />} aria-label="Delete reminder" onClick={() => act(r, 'delete')}>
              {phone ? 'Delete' : null}
            </Button>
          </div>
        );
        return (
          <div key={r.id} className={cn('flex items-start gap-3 rounded-xl border px-3.5 py-2.5', due ? 'border-warning/40 bg-warning-soft' : 'border-border bg-surface')}>
            {due ? <BellRing className="mt-0.5 h-4 w-4 shrink-0 text-warning" /> : <Bell className="mt-0.5 h-4 w-4 shrink-0 text-muted" />}
            <div className="min-w-0 flex-1">
              <div className={cn('font-medium', phone ? 'text-[15px]' : 'text-[13px]', due ? 'text-warning' : 'text-fg')}>{due ? `Reminder, due ${whenShort(r.at)}` : `Reminder for ${whenShort(r.at)}`}</div>
              {r.note && <div className={cn('mt-0.5 break-words whitespace-pre-wrap text-fg', phone ? 'text-[15px]' : 'text-[13px]')}>{r.note}</div>}
              {phone && buttons}
            </div>
            {!phone && buttons}
          </div>
        );
      })}
      <RemindDialog open={!!editing} onClose={() => setEditing(null)} threadId={threadId} existing={editing ?? undefined} />
    </div>
  );
}

export function SaveSearchDialog({ open, onClose, query }: { open: boolean; onClose: () => void; query: string }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) setName(query.slice(0, 60));
  }, [open, query]);
  const save = async () => {
    setBusy(true);
    try {
      await post('/saved-searches', { name: name.trim(), query });
      qc.invalidateQueries({ queryKey: ['saved-searches'] });
      toast.success(`Saved “${name.trim()}” in the menu`);
      onClose();
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Save this search"
      description="It appears in the menu under Saved searches, one click away."
      size="sm"
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={!name.trim()} loading={busy} onClick={save}>
            Save search
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <Field label="Name">
          <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} aria-label="Name" autoFocus />
        </Field>
        <div className="flex items-center gap-2 rounded-lg bg-surface-2 px-3 py-2 font-mono text-[12.5px] break-all text-muted">
          <Search className="h-3.5 w-3.5 shrink-0" />
          {query}
        </div>
      </div>
    </Dialog>
  );
}

// "Attach from email": files from mail in your inboxes, newest first. They're reused from storage,
// so nothing is downloaded or uploaded again.
export function AttachFromEmailDialog({ open, onClose, onPick }: { open: boolean; onClose: () => void; onPick: (files: PickableAttachment[]) => void }) {
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  const [picked, setPicked] = useState<Map<number, PickableAttachment>>(new Map());
  useEffect(() => {
    const t = setTimeout(() => setDebounced(q.trim()), 250);
    return () => clearTimeout(t);
  }, [q]);
  useEffect(() => {
    if (open) {
      setQ('');
      setPicked(new Map());
    }
  }, [open]);
  const list = useQuery({ queryKey: ['pickable-attachments', debounced], queryFn: () => get<PickableAttachment[]>(`/attachments?q=${encodeURIComponent(debounced)}`), enabled: open, staleTime: 30_000 });
  const toggle = (a: PickableAttachment) => {
    const next = new Map(picked);
    if (next.has(a.id)) next.delete(a.id);
    else next.set(a.id, a);
    setPicked(next);
  };
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Attach from email"
      description="Pick files from mail in your inboxes. They're added without downloading or uploading them again."
      size="md"
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            disabled={!picked.size}
            onClick={() => {
              onPick([...picked.values()]);
              onClose();
            }}
          >
            {picked.size ? `Attach ${picked.size} file${picked.size === 1 ? '' : 's'}` : 'Attach'}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 h-[15px] w-[15px] -translate-y-1/2 text-faint" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by file name, subject or sender" aria-label="Search attachments" className="pl-8" autoFocus />
        </div>
        <div className="max-h-[50vh] min-h-[120px] overflow-y-auto rounded-lg border border-border" role="listbox" aria-multiselectable aria-label="Attachments">
          {list.isLoading && <div className="px-3.5 py-4 text-[13px] text-muted">Loading…</div>}
          {list.data?.length === 0 && <div className="px-3.5 py-4 text-[13px] text-muted">{debounced ? 'No files match.' : 'No attachments in your mail yet.'}</div>}
          {list.data?.map((a) => {
            const on = picked.has(a.id);
            return (
              <button
                key={a.id}
                type="button"
                role="option"
                aria-selected={on}
                onClick={() => toggle(a)}
                className={cn('flex w-full items-center gap-3 border-b border-border px-3.5 py-2.5 text-left last:border-b-0', on ? 'bg-primary-soft' : 'hover:bg-surface-2')}
              >
                <span className={cn('grid h-5 w-5 shrink-0 place-items-center rounded-[5px] border', on ? 'border-primary bg-primary text-primary-fg' : 'border-border')}>{on && <Check className="h-3.5 w-3.5" />}</span>
                <FileText className="h-5 w-5 shrink-0 text-faint" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13.5px] font-medium">{a.filename || 'Unnamed file'}</span>
                  <span className="block truncate text-[12px] text-muted">
                    {bytes(a.size)} · {a.from} · {a.subject || '(no subject)'} · {listDate(a.sentAt)}
                  </span>
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </Dialog>
  );
}
