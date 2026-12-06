// Reply templates: saved replies to drop into a message (WinguSuite's "custom response templates").
// Personal ones are only yours; shared ones belong to an inbox and everyone in it can use and edit
// them. Server: templates routes in src/worker/routes/personal.ts.
import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { FileText, Pencil, Plus, Trash2, UsersRound } from 'lucide-react';
import { del, errorText, get, post, put } from '../../lib/api';
import type { Mailbox } from '../../lib/types';
import { Button } from '../../components/ui/button';
import { Checkbox, Field, Input, Select } from '../../components/ui/form';
import { Card, CardHeader, PageHeader } from '../../components/ui/misc';
import { Dialog, useToast } from '../../components/ui/overlay';
import { useMailboxes } from './data';

export interface Template {
  id: number;
  name: string;
  subject: string;
  html: string;
  mailboxId: number | null;
  mine: boolean;
  owner: string | null;
}

// Placeholders filled in when a template goes into a message.
export const PLACEHOLDERS = ['{first name}', '{name}', '{email}', '{my name}', '{my first name}', '{date}'];

export function fillTemplate(html: string, ctx: { to?: { name: string; address: string }; myName: string }): string {
  const esc = (v: string) => v.replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]!);
  const toName = (ctx.to?.name || '').trim();
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  const values: Record<string, string> = {
    'first name': toName.split(/\s+/)[0] || 'there',
    name: toName || ctx.to?.address || '',
    email: ctx.to?.address ?? '',
    'my name': ctx.myName,
    'my first name': ctx.myName.split(/\s+/)[0] ?? '',
    date: `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()}`,
  };
  return html.replace(/\{(first name|name|email|my name|my first name|date)\}/gi, (_m, k: string) => esc(values[k.toLowerCase()] ?? ''));
}

export function useTemplates(enabled = true) {
  return useQuery({ queryKey: ['templates'], queryFn: () => get<Template[]>('/templates'), staleTime: 60_000, enabled });
}

const preview = (html: string) => {
  const t = document.createElement('template');
  t.innerHTML = html;
  return (t.content.textContent ?? '').replace(/\s+/g, ' ').trim();
};

// Pick a template to insert, or save the current message as one.
export function TemplatePicker({
  open,
  onClose,
  onInsert,
  current,
  mailboxId,
  mailboxes,
}: {
  open: boolean;
  onClose: () => void;
  onInsert: (t: Template) => void;
  current: { subject: string; html: string };
  mailboxId: number;
  mailboxes: Mailbox[];
}) {
  const q = useTemplates(open);
  const [saving, setSaving] = useState(false);
  const box = mailboxes.find((m) => m.id === mailboxId);
  return (
    <>
      <Dialog
        open={open && !saving}
        onClose={onClose}
        title="Templates"
        description={`Insert a saved reply. These fill themselves in: ${PLACEHOLDERS.join(' ')}. Shared templates belong to an inbox and everyone in it can use them.`}
        icon={<FileText />}
        size="md"
        footerStart={
          <a href="/settings/templates" className="text-[13px] text-primary-text underline">
            Manage templates
          </a>
        }
        footer={
          <>
            <Button onClick={onClose}>Close</Button>
            <Button variant="primary" icon={<Plus className="h-4 w-4" />} onClick={() => setSaving(true)}>
              Save this message as a template
            </Button>
          </>
        }
      >
        <div className="max-h-[55vh] min-h-[100px] overflow-y-auto rounded-lg border border-border" role="listbox" aria-label="Templates">
          {q.isLoading && <div className="px-3.5 py-4 text-[13px] text-muted">Loading…</div>}
          {q.data?.length === 0 && <div className="px-3.5 py-4 text-[13px] text-muted">No templates yet. Write a reply you send often, then press “Save this message as a template”.</div>}
          {q.data?.map((t) => (
            <button
              key={t.id}
              type="button"
              role="option"
              aria-selected={false}
              onClick={() => {
                onInsert(t);
                onClose();
              }}
              className="flex w-full items-start gap-3 border-b border-border px-3.5 py-2.5 text-left last:border-b-0 hover:bg-surface-2"
            >
              <FileText className="mt-0.5 h-4 w-4 shrink-0 text-faint" />
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-1.5 text-[13.5px] font-medium">
                  {t.name}
                  {t.mailboxId && (
                    <span className="inline-flex items-center gap-1 rounded-[5px] bg-surface-2 px-1.5 py-px text-[10.5px] font-medium text-faint">
                      <UsersRound className="h-3 w-3" />
                      {mailboxes.find((m) => m.id === t.mailboxId)?.address.split('@')[0] ?? 'shared'}
                    </span>
                  )}
                </span>
                <span className="block truncate text-[12px] text-muted">{[t.subject, preview(t.html)].filter(Boolean).join(' · ') || 'Empty'}</span>
              </span>
            </button>
          ))}
        </div>
      </Dialog>
      <TemplateDialog
        open={saving}
        onClose={() => setSaving(false)}
        onSaved={() => {
          setSaving(false);
          onClose();
        }}
        initial={{ name: '', subject: current.subject.replace(/^\s*(re|fwd?)\s*:\s*/i, ''), html: current.html, mailboxId: null }}
        sharedChoice={box?.kind === 'shared' ? box : undefined}
        existing={q.data ?? []}
      />
    </>
  );
}

// New template (from the composer) or rename / re-share one (from settings). The body comes from the
// message it was saved from; to change it, write the new version and save it under the same name.
function TemplateDialog({
  open,
  onClose,
  onSaved,
  initial,
  id,
  sharedChoice,
  existing,
  mailboxes,
}: {
  open: boolean;
  onClose: () => void;
  onSaved: () => void;
  initial: { name: string; subject: string; html: string; mailboxId: number | null };
  id?: number;
  sharedChoice?: Mailbox; // composer: offer to share with this (shared) inbox
  existing: Template[];
  mailboxes?: Mailbox[]; // settings: pick any inbox to share with
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const [name, setName] = useState('');
  const [subject, setSubject] = useState('');
  const [mailboxId, setMailboxId] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!open) return;
    setName(initial.name);
    setSubject(initial.subject);
    setMailboxId(initial.mailboxId);
  }, [open, initial.name, initial.subject, initial.mailboxId]);
  const same = !id ? existing.find((t) => t.name.toLowerCase() === name.trim().toLowerCase() && (t.mine || t.mailboxId === mailboxId)) : undefined;
  const save = async () => {
    setBusy(true);
    try {
      const body = { name: name.trim(), subject: subject.trim(), html: initial.html, mailboxId };
      if (id) await put(`/templates/${id}`, body);
      else if (same) await put(`/templates/${same.id}`, body);
      else await post('/templates', body);
      await qc.invalidateQueries({ queryKey: ['templates'] });
      toast.success(same ? `Updated the template “${body.name}”` : `Saved the template “${body.name}”`);
      onSaved();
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
      title={id ? 'Edit template' : 'Save as a template'}
      size="sm"
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={!name.trim()} loading={busy} onClick={save}>
            {same ? 'Replace it' : 'Save template'}
          </Button>
        </>
      }
    >
      <div className="space-y-3.5">
        <Field label="Name">
          <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder="Refund policy" aria-label="Template name" autoFocus />
        </Field>
        <Field label="Subject (used when the message has none)">
          <Input value={subject} onChange={(e) => setSubject(e.target.value)} maxLength={300} aria-label="Template subject" />
        </Field>
        {sharedChoice && <Checkbox label={`Share with everyone in ${sharedChoice.address}`} checked={mailboxId === sharedChoice.id} onChange={(v) => setMailboxId(v ? sharedChoice.id : null)} />}
        {mailboxes && (
          <Field label="Who can use it">
            <Select value={mailboxId ?? ''} onChange={(e) => setMailboxId(e.target.value ? Number(e.target.value) : null)} aria-label="Who can use it">
              <option value="">Only me</option>
              {mailboxes.map((m) => (
                <option key={m.id} value={m.id}>
                  Everyone in {m.address}
                </option>
              ))}
            </Select>
          </Field>
        )}
        {same && <p className="text-[12.5px] text-warning">A template named “{same.name}” already exists. Saving replaces it with this message.</p>}
        {!id && <div className="max-h-28 overflow-hidden rounded-lg bg-surface-2 px-3 py-2 text-[12.5px] text-muted">{preview(initial.html) || 'The message is empty.'}</div>}
      </div>
    </Dialog>
  );
}

// Settings → Templates.
export function TemplatesSettings() {
  const q = useTemplates();
  const { data: mailboxes = [] } = useMailboxes();
  const qc = useQueryClient();
  const toast = useToast();
  const [editing, setEditing] = useState<Template | null>(null);
  return (
    <div className="space-y-6">
      <PageHeader title="Templates" description="Saved replies for the composer (the page icon next to the paperclip). To change a template's text, write the new version in a message and save it under the same name." />
      <Card>
        <CardHeader icon={<FileText className="h-5 w-5" />} title="Your templates" />
        <div className="divide-y divide-border">
          {q.data?.length === 0 && <div className="px-5 py-4 text-[13px] text-muted">No templates yet.</div>}
          {q.data?.map((t) => (
            <div key={t.id} className="flex items-center gap-3 px-5 py-3">
              <div className="min-w-0 flex-1">
                <div className="text-sm font-medium">{t.name}</div>
                <div className="truncate text-xs text-muted">
                  {t.mailboxId ? `Shared with ${mailboxes.find((m) => m.id === t.mailboxId)?.address ?? 'an inbox'}${t.mine ? '' : ` · by ${t.owner ?? 'someone'}`}` : 'Only you'} · {preview(t.html) || 'Empty'}
                </div>
              </div>
              <Button size="xs" variant="ghost" icon={<Pencil className="h-3.5 w-3.5" />} onClick={() => setEditing(t)}>
                Edit
              </Button>
              <Button
                size="xs"
                variant="ghost"
                icon={<Trash2 className="h-3.5 w-3.5" />}
                aria-label={`Delete template ${t.name}`}
                onClick={() =>
                  del(`/templates/${t.id}`)
                    .then(() => qc.invalidateQueries({ queryKey: ['templates'] }))
                    .then(() => toast.success('Template deleted'))
                    .catch((e) => toast.error(errorText(e)))
                }
              />
            </div>
          ))}
        </div>
      </Card>
      <TemplateDialog
        open={!!editing}
        onClose={() => setEditing(null)}
        onSaved={() => setEditing(null)}
        id={editing?.id}
        initial={{ name: editing?.name ?? '', subject: editing?.subject ?? '', html: editing?.html ?? '', mailboxId: editing?.mailboxId ?? null }}
        existing={q.data ?? []}
        mailboxes={mailboxes}
      />
    </div>
  );
}
