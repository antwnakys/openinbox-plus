// Linked conversations and custom fields in the conversation view. Server: src/worker/routes/organize.ts.
import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link2, ListChecks, Search, X } from 'lucide-react';
import { useNavigate } from 'react-router';
import { del, errorText, get, post, put } from '../../lib/api';
import { listDate } from '../../lib/format';
import { cn } from '../../lib/utils';
import type { CustomField, Mailbox, ThreadSummary } from '../../lib/types';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/form';
import { Dialog, useToast } from '../../components/ui/overlay';

interface LinkedThread {
  id: number;
  subject: string;
  mailboxId: number;
  folder: string;
  lastMessageAt: number;
  messageCount: number;
}

const FOLDER_NAMES: Record<string, string> = { inbox: 'Inbox', archive: 'Archive', spam: 'Spam', trash: 'Trash' };

export function ThreadLinks({ threadId, mailboxes, phone }: { threadId: number; mailboxes: Mailbox[]; phone?: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const q = useQuery({ queryKey: ['thread-links', threadId], queryFn: () => get<LinkedThread[]>(`/threads/${threadId}/links`), staleTime: 30_000 });
  if (!q.data?.length) return null;
  const unlink = async (other: number) => {
    try {
      await del(`/threads/${threadId}/links/${other}`);
      qc.invalidateQueries({ queryKey: ['thread-links', threadId] });
      qc.invalidateQueries({ queryKey: ['thread-links', other] });
      toast.success('Unlinked');
    } catch (e) {
      toast.error(errorText(e));
    }
  };
  return (
    <div className={cn('mb-3 rounded-xl border border-border bg-surface', phone && 'mx-4')} data-testid="thread-links">
      <div className="flex items-center gap-2 border-b border-border px-3.5 py-2 text-[12.5px] font-medium text-muted">
        <Link2 className="h-3.5 w-3.5" /> Linked conversations
      </div>
      {q.data.map((t) => {
        const box = mailboxes.length > 1 ? mailboxes.find((m) => m.id === t.mailboxId) : undefined;
        return (
          <div key={t.id} className="flex items-center gap-2 border-b border-border pr-1.5 last:border-b-0">
            <button type="button" onClick={() => navigate(`/mail/all/allmail/${t.id}`)} className="flex min-w-0 flex-1 items-center gap-2 py-2 pl-3.5 text-left hover:text-primary-text">
              <span className={cn('min-w-0 flex-1 truncate font-medium', phone ? 'text-[15px]' : 'text-[13px]')}>{t.subject || '(no subject)'}</span>
              <span className="shrink-0 text-[12px] text-faint">
                {[box?.address.split('@')[0], FOLDER_NAMES[t.folder], listDate(t.lastMessageAt)].filter(Boolean).join(' · ')}
              </span>
            </button>
            <button type="button" onClick={() => unlink(t.id)} aria-label={`Unlink ${t.subject}`} className="grid h-8 w-8 shrink-0 place-items-center rounded-md text-faint hover:bg-surface-2 hover:text-fg">
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        );
      })}
    </div>
  );
}

export function LinkDialog({ open, onClose, threadId }: { open: boolean; onClose: () => void; threadId: number }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setDebounced(q.trim()), 250);
    return () => clearTimeout(t);
  }, [q]);
  useEffect(() => {
    if (open) setQ('');
  }, [open]);
  const results = useQuery({
    queryKey: ['link-search', debounced],
    queryFn: () => get<{ threads: ThreadSummary[] }>(`/search?mailbox=all&q=${encodeURIComponent(`${debounced} in:anywhere`)}`).then((r) => r.threads),
    enabled: open && debounced.length > 1,
    staleTime: 30_000,
  });
  const link = async (other: ThreadSummary) => {
    try {
      await post(`/threads/${threadId}/links`, { threadId: other.id });
      qc.invalidateQueries({ queryKey: ['thread-links', threadId] });
      qc.invalidateQueries({ queryKey: ['thread-links', other.id] });
      toast.success(`Linked to “${other.subject || '(no subject)'}”`);
      onClose();
    } catch (e) {
      toast.error(errorText(e));
    }
  };
  const list = (results.data ?? []).filter((t) => t.id !== threadId);
  return (
    <Dialog open={open} onClose={onClose} title="Link a conversation" description="Tie related mail together, like an invoice, its shipping email and a support ticket. Search by words, sender or a mail ID." size="md" footer={<Button onClick={onClose}>Close</Button>}>
      <div className="space-y-3">
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 h-[15px] w-[15px] -translate-y-1/2 text-faint" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search mail to link" aria-label="Search mail to link" className="pl-8" autoFocus />
        </div>
        <div className="max-h-[50vh] min-h-[100px] overflow-y-auto rounded-lg border border-border">
          {debounced.length < 2 && <div className="px-3.5 py-4 text-[13px] text-muted">Type at least two letters.</div>}
          {debounced.length > 1 && results.isLoading && <div className="px-3.5 py-4 text-[13px] text-muted">Searching…</div>}
          {debounced.length > 1 && results.data && list.length === 0 && <div className="px-3.5 py-4 text-[13px] text-muted">No conversations match.</div>}
          {list.map((t) => (
            <button key={t.id} type="button" onClick={() => link(t)} className="flex w-full items-center gap-3 border-b border-border px-3.5 py-2.5 text-left last:border-b-0 hover:bg-surface-2">
              <Link2 className="h-4 w-4 shrink-0 text-faint" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13.5px] font-medium">{t.subject || '(no subject)'}</span>
                <span className="block truncate text-[12px] text-muted">
                  {t.participants.map((p) => p.name || p.address).join(', ')} · {listDate(t.lastMessageAt)}
                </span>
              </span>
            </button>
          ))}
        </div>
      </div>
    </Dialog>
  );
}

// The inbox's custom fields with this conversation's values, editable in place.
export function ThreadFields({ threadId, fields, phone }: { threadId: number; fields: CustomField[]; phone?: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['thread-fields', threadId], queryFn: () => get<{ fieldId: number; value: string }[]>(`/threads/${threadId}/fields`), staleTime: 30_000, enabled: fields.length > 0 });
  const [drafts, setDrafts] = useState<Record<number, string>>({});
  useEffect(() => setDrafts({}), [threadId]);
  if (!fields.length) return null;
  const value = (id: number) => drafts[id] ?? q.data?.find((v) => v.fieldId === id)?.value ?? '';
  const save = async (f: CustomField, v: string) => {
    const current = q.data?.find((x) => x.fieldId === f.id)?.value ?? '';
    if (v.trim() === current) return;
    try {
      await put(`/threads/${threadId}/fields/${f.id}`, { value: v.trim() });
      await qc.invalidateQueries({ queryKey: ['thread-fields', threadId] });
      setDrafts((d) => {
        const n = { ...d };
        delete n[f.id];
        return n;
      });
      toast.success(v.trim() ? `${f.name}: ${v.trim()}` : `${f.name} cleared`);
    } catch (e) {
      toast.error(errorText(e));
    }
  };
  const control = 'h-8 rounded-lg border border-border bg-bg px-2 text-[13px] text-fg outline-none focus:border-primary focus:ring-2 focus:ring-[var(--ring)]';
  return (
    <div className={cn('mb-3 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border border-border bg-surface px-3.5 py-2.5', phone && 'mx-4')} data-testid="thread-fields">
      {!phone && <ListChecks className="h-4 w-4 shrink-0 text-faint" aria-hidden />}
      {fields.map((f) => (
        <label key={f.id} className={cn('flex min-w-0 items-center gap-2', phone && 'w-full')}>
          <span className={cn('shrink-0 font-medium text-muted', phone ? 'w-[72px] truncate text-[14px]' : 'text-[12.5px]')}>{f.name}</span>
          {f.kind === 'select' ? (
            <select aria-label={f.name} value={value(f.id)} onChange={(e) => save(f, e.target.value)} className={cn(control, 'pr-7', phone && 'flex-1')}>
              <option value="">—</option>
              {[...new Set([...f.options, value(f.id)].filter(Boolean))].map((o) => (
                <option key={o} value={o}>
                  {o}
                </option>
              ))}
            </select>
          ) : (
            <input
              aria-label={f.name}
              value={value(f.id)}
              placeholder="—"
              maxLength={200}
              onChange={(e) => setDrafts((d) => ({ ...d, [f.id]: e.target.value }))}
              onBlur={(e) => save(f, e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
              className={cn(control, phone ? 'flex-1' : 'w-36')}
            />
          )}
        </label>
      ))}
    </div>
  );
}
