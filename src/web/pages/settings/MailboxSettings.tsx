import { useEffect, useState } from 'react';
import { fillSignature } from '../mail/compose';
import { ColorPicker } from '../../components/ColorPicker';
import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router';
import { zipSync } from 'fflate';
import { CalendarClock, Download, FileUp, Funnel, PenLine, Plus, Tag, Trash, Forward, Lock, ListChecks, Folder } from 'lucide-react';
import { del, get, patch, post, put, api, errorText } from '../../lib/api';
import { useAction, useInvalidate } from '../../lib/hooks';
import { cleanSignature } from '../../lib/sanitize';
import { downloadBlob } from '../../lib/utils';
import type { CustomField, Label, Mailbox } from '../../lib/types';
import { Button } from '../../components/ui/button';
import { Checkbox, Field, Input, SegmentedControl, Select, Switch, Textarea } from '../../components/ui/form';
import { Alert, Card, CardHeader, EmptyState, PageHeader, PageSpinner } from '../../components/ui/misc';
import { Dialog } from '../../components/ui/overlay';
import { folderTree, labelChip } from '../mail/labels';
import { FilterDialog, type Filter } from './FilterDialog';

interface BoxSettings {
  signature: string;
  autoReply: { enabled: boolean; subject: string; body: string; startAt?: number | null; endAt?: number | null } | null;
  forwardTo: string[];
  displayName: string;
  destinations: { address: string; verified: boolean }[];
}

export type MailSection = 'signature' | 'auto-reply' | 'forwarding' | 'labels' | 'filters' | 'fields' | 'import-export';

export const MAIL_SECTIONS: { id: MailSection; label: string; description: string }[] = [
  { id: 'signature', label: 'Signature', description: 'Your sender name and the signature added to new messages and replies.' },
  { id: 'auto-reply', label: 'Auto-reply', description: "Answer incoming mail automatically, for example while you're away. Each sender gets it at most once every 4 days; mailing lists never do." },
  { id: 'forwarding', label: 'Forwarding', description: 'Keep a copy here and forward every message to another address. Forwarding goes through Cloudflare, not your sending quota.' },
  { id: 'labels', label: 'Labels', description: 'Organize conversations. Filters can apply labels automatically.' },
  { id: 'filters', label: 'Filters', description: 'Rules applied to new mail as it arrives, in order.' },
  { id: 'fields', label: 'Fields', description: 'Your own fields on conversations, like Status or Reference number. Search them with field:Status=Waiting.' },
  { id: 'import-export', label: 'Import & export', description: 'Bring mail from another account as .eml files, or download everything in this inbox as a zip of .eml files.' },
];

// One mail section for one inbox. The inbox comes from ?inbox= so the choice survives switching
// sections.
export function MailboxSettings({ section }: { section: MailSection }) {
  const boxes = useQuery({ queryKey: ['mailboxes'], queryFn: () => get<Mailbox[]>('/mailboxes') });
  const [params, setParams] = useSearchParams();
  const meta = MAIL_SECTIONS.find((s) => s.id === section)!;
  if (boxes.isLoading) return <PageSpinner />;
  if (!boxes.data?.length) return <EmptyState title="No inboxes">Ask an admin to give you access to an inbox.</EmptyState>;
  const box = boxes.data.find((b) => b.id === Number(params.get('inbox'))) ?? boxes.data[0];
  return (
    <div className="space-y-6">
      <PageHeader
        title={meta.label}
        description={meta.description}
        actions={
          boxes.data.length > 1 && (
            <Select value={box.id} onChange={(e) => setParams({ inbox: e.target.value }, { replace: true })} className="min-w-64" aria-label="Inbox">
              {boxes.data.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.address}
                </option>
              ))}
            </Select>
          )
        }
      />
      {section === 'signature' && <Signature box={box} key={box.id} />}
      {section === 'auto-reply' && <AutoReply box={box} key={box.id} />}
      {section === 'forwarding' && <Forwarding box={box} key={box.id} />}
      {section === 'labels' && <Labels box={box} key={box.id} />}
      {section === 'filters' && <Filters box={box} key={box.id} />}
      {section === 'fields' && <Fields box={box} key={box.id} />}
      {section === 'import-export' && <ImportExport box={box} key={box.id} />}
    </div>
  );
}

function useBoxSettings(box: Mailbox, watchPending = false) {
  const q = useQuery({
    queryKey: ['box-settings', box.id],
    queryFn: () => get<BoxSettings>(`/mailboxes/${box.id}/settings`),
    // Forwarding: the owner of a new address clicks the verification link in another tab or app.
    refetchOnWindowFocus: watchPending ? (query) => !!query.state.data?.destinations.some((d) => !d.verified) : false,
  });
  const [s, setS] = useState<BoxSettings | null>(null);
  const { run, busy } = useAction();
  const invalidate = useInvalidate();
  useEffect(() => {
    if (q.data) setS(q.data);
  }, [q.data]);
  const save = (key: string, body: Partial<BoxSettings>, msg: string) =>
    run(key, () => patch(`/mailboxes/${box.id}/settings`, body).then(() => invalidate(['box-settings', box.id], ['mailboxes'])), msg);
  return { s, setS, save, busy };
}

function Signature({ box }: { box: Mailbox }) {
  const { s, setS, save, busy } = useBoxSettings(box);
  if (!s) return <PageSpinner />;
  return (
    <Card>
      <CardHeader icon={<PenLine className="h-5 w-5" />} title="Name and signature" description={box.canSend ? undefined : 'You can read this inbox but not send from it.'} />
      <div className="space-y-4 p-5">
        <Field label="Sender name">
          <Input value={s.displayName} onChange={(e) => setS({ ...s, displayName: e.target.value })} disabled={!box.canSend} />
        </Field>
        <Field label="Signature" hint="Plain text or HTML, such as a signature from a generator. Tables, images, links and styles are kept; scripts and positioning are removed. Write {email} where the address goes: it becomes the address you send from.">
          <Textarea value={s.signature} onChange={(e) => setS({ ...s, signature: e.target.value })} rows={4} className="font-mono text-[13px] max-md:text-[16px]" disabled={!box.canSend} />
        </Field>
        {s.signature && (
          <div>
            <div className="mb-1.5 text-[12.5px] font-medium">Preview</div>
            <div className="oi-signature rounded-lg border border-border bg-surface-2 p-3 text-[13px]" dangerouslySetInnerHTML={{ __html: cleanSignature(fillSignature(s.signature, box.address)) }} />
          </div>
        )}
        <div className="flex justify-end">
          <Button variant="primary" disabled={!box.canSend} loading={busy === 'sig'} onClick={() => save('sig', { displayName: s.displayName, signature: cleanSignature(s.signature) }, 'Saved')}>
            Save
          </Button>
        </div>
      </div>
    </Card>
  );
}

function AutoReply({ box }: { box: Mailbox }) {
  const { s, setS, save, busy } = useBoxSettings(box);
  if (!s) return <PageSpinner />;
  const reply = s.autoReply ?? { enabled: false, subject: '', body: '' };
  const toLocal = (ms?: number | null) => (ms ? new Date(ms - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 16) : '');
  return (
    <Card>
      <CardHeader
        icon={<CalendarClock className="h-5 w-5" />}
        title="Send an automatic reply"
        description={reply.enabled ? 'On. Save to apply your changes.' : 'Off'}
        action={<Switch checked={reply.enabled} onChange={(v) => setS({ ...s, autoReply: { ...reply, enabled: v } })} disabled={!box.canSend} label="Auto-reply" />}
      />
      <div className="space-y-4 p-5">
        <Field label="Subject" hint="Leave empty to use “Re: <their subject>”.">
          <Input value={reply.subject} onChange={(e) => setS({ ...s, autoReply: { ...reply, subject: e.target.value } })} />
        </Field>
        <Field label="Message">
          <Textarea value={reply.body} onChange={(e) => setS({ ...s, autoReply: { ...reply, body: e.target.value } })} rows={4} placeholder="Thanks for your email. I'm away until Monday and will reply when I'm back." />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Start (optional)">
            <Input type="datetime-local" value={toLocal(reply.startAt)} onChange={(e) => setS({ ...s, autoReply: { ...reply, startAt: e.target.value ? new Date(e.target.value).getTime() : null } })} />
          </Field>
          <Field label="End (optional)">
            <Input type="datetime-local" value={toLocal(reply.endAt)} onChange={(e) => setS({ ...s, autoReply: { ...reply, endAt: e.target.value ? new Date(e.target.value).getTime() : null } })} />
          </Field>
        </div>
        <p className="text-xs text-muted">Auto-replies are sent through your sending provider and count toward its limits.</p>
        <div className="flex justify-end">
          <Button variant="primary" disabled={!box.canSend} loading={busy === 'auto'} onClick={() => save('auto', { autoReply: { ...reply, body: reply.body } }, reply.enabled ? 'Auto-reply is on' : 'Saved')}>
            Save
          </Button>
        </div>
      </div>
    </Card>
  );
}

function Forwarding({ box }: { box: Mailbox }) {
  const { s, setS, save, busy } = useBoxSettings(box, true);
  if (!s) return <PageSpinner />;
  return (
    <Card>
      <CardHeader icon={<Forward className="h-5 w-5" />} title="Forward a copy to" />
      <div className="space-y-3 p-5">
        {s.destinations.length === 0 ? (
          <Alert tone="neutral">No forwarding addresses yet. An admin adds and verifies them in Admin → Settings → Forwarding addresses.</Alert>
        ) : (
          s.destinations.map((d) => (
            <Checkbox
              key={d.address}
              disabled={!d.verified}
              label={d.address}
              hint={d.verified ? undefined : 'Waiting for the owner to click the verification link'}
              checked={s.forwardTo.includes(d.address)}
              onChange={(v) => setS({ ...s, forwardTo: v ? [...s.forwardTo, d.address] : s.forwardTo.filter((x) => x !== d.address) })}
            />
          ))
        )}
        {s.destinations.length > 0 && (
          <div className="flex justify-end">
            <Button variant="primary" disabled={!box.canSend} loading={busy === 'fwd'} onClick={() => save('fwd', { forwardTo: s.forwardTo }, 'Forwarding saved')}>
              Save
            </Button>
          </div>
        )}
      </div>
    </Card>
  );
}

function Labels({ box }: { box: Mailbox }) {
  const [name, setName] = useState('');
  const [color, setColor] = useState<string>('blue');
  const [personal, setPersonal] = useState(false);
  const [kind, setKind] = useState<'label' | 'folder'>('label');
  const [parentId, setParentId] = useState<number | null>(null);
  const tree = folderTree(box.labels);
  const [editing, setEditing] = useState<Label | null>(null);
  const { run } = useAction();
  const invalidate = useInvalidate();
  const refresh = () => invalidate(['mailboxes'], ['threads']);
  return (
    <Card>
      <CardHeader icon={<Tag className="h-5 w-5" />} title="Labels and folders" description="A label is a tag; a conversation can have many. A folder moves a conversation out of the Inbox, one folder at a time. Click one to rename, recolor or delete it." />
      <div className="space-y-4 p-5">
        <div className="flex flex-wrap gap-2">
          {box.labels.length === 0 && <span className="text-[13px] text-muted">No labels yet.</span>}
          {box.labels.map((l) => (
            <button key={l.id} type="button" onClick={() => setEditing(l)} className="label-chip inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium" style={labelChip(l.color)} title={l.personal ? 'Only you see this label' : undefined}>
              {l.kind === 'folder' && <Folder className="h-3 w-3" aria-label="Folder" />}
              {l.personal && <Lock className="h-3 w-3" aria-label="Only you" />}
              {l.name}
            </button>
          ))}
        </div>
        <form
          className="flex flex-wrap gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            run('add', () => post(`/mailboxes/${box.id}/labels`, { name, color, kind, personal: box.kind === 'shared' && personal, parentId: kind === 'folder' ? parentId : null }).then(() => { setName(''); refresh(); }), kind === 'folder' ? 'Folder created' : 'Label created');
          }}
        >
          <SegmentedControl
            value={kind}
            onChange={setKind}
            options={[
              { value: 'label', label: 'Label' },
              { value: 'folder', label: 'Folder' },
            ]}
          />
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder={kind === 'folder' ? 'New folder' : 'New label'} required className="max-w-56" aria-label="Name" />
          {kind === 'folder' && tree.length > 0 && (
            <Select value={parentId ?? ''} onChange={(e) => setParentId(e.target.value ? Number(e.target.value) : null)} className="h-9 !w-auto max-w-64" aria-label="Inside">
              <option value="">At the top</option>
              {tree.map(({ folder, path }) => (
                <option key={folder.id} value={folder.id}>
                  Inside {path}
                </option>
              ))}
            </Select>
          )}
          <ColorPicker value={color} onChange={(c) => c && setColor(c)} />
          <Button type="submit" icon={<Plus className="h-4 w-4" />}>
            Add
          </Button>
          {box.kind === 'shared' && (
            <div className="flex w-full items-center gap-2 pt-1">
              <Checkbox label={`Only me (a personal ${kind} the rest of the team doesn't see)`} checked={personal} onChange={setPersonal} />
            </div>
          )}
        </form>
      </div>
      {editing && (
        <Dialog
          open
          onClose={() => setEditing(null)}
          title="Edit label"
          size="sm"
          footer={
            <>
              <Button variant="ghost" icon={<Trash className="h-4 w-4" />} onClick={() => run('del', () => del(`/labels/${editing.id}`).then(() => { setEditing(null); refresh(); }), 'Label deleted')}>
                Delete
              </Button>
              <Button variant="primary" onClick={() => run('save', () => patch(`/labels/${editing.id}`, { name: editing.name, color: editing.color, ...(editing.kind === 'folder' ? { parentId: editing.parentId ?? null } : {}) }).then(() => { setEditing(null); refresh(); }), 'Saved')}>
                Save
              </Button>
            </>
          }
        >
          <div className="space-y-3">
            <Input value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} />
            {editing.kind === 'folder' && (
              <Select value={editing.parentId ?? ''} onChange={(e) => setEditing({ ...editing, parentId: e.target.value ? Number(e.target.value) : null })} aria-label="Inside">
                <option value="">At the top</option>
                {tree
                  .filter(({ folder }) => folder.id !== editing.id)
                  .map(({ folder, path }) => (
                    <option key={folder.id} value={folder.id}>
                      Inside {path}
                    </option>
                  ))}
              </Select>
            )}
            <ColorPicker value={editing.color ?? null} onChange={(c) => c && setEditing({ ...editing, color: c })} />
          </div>
        </Dialog>
      )}
    </Card>
  );
}

function Fields({ box }: { box: Mailbox }) {
  const fields = box.fields ?? [];
  const [editing, setEditing] = useState<Partial<CustomField> | null>(null);
  const { run, busy } = useAction();
  const invalidate = useInvalidate();
  const refresh = () => invalidate(['mailboxes'], ['thread-fields']);
  const [optionsText, setOptionsText] = useState('');
  const open = (f: Partial<CustomField>) => {
    setEditing(f);
    setOptionsText((f.options ?? []).join(', '));
  };
  const save = () => {
    if (!editing) return;
    const payload = { name: editing.name ?? '', kind: editing.kind ?? 'text', options: optionsText.split(',').map((o) => o.trim()).filter(Boolean) };
    run('save', () => (editing.id ? put(`/fields/${editing.id}`, payload) : post(`/mailboxes/${box.id}/fields`, payload)).then(() => { setEditing(null); refresh(); }), 'Field saved');
  };
  return (
    <Card>
      <CardHeader icon={<ListChecks className="h-5 w-5" />} title="Fields" action={<Button size="sm" icon={<Plus className="h-4 w-4" />} onClick={() => open({ kind: 'select', name: '', options: [] })}>New field</Button>} />
      <div className="divide-y divide-border">
        {fields.length === 0 && <div className="px-5 py-4 text-[13px] text-muted">No fields yet. Add one, like Status (a list: New, Waiting, Done) or Reference (text).</div>}
        {fields.map((f) => (
          <div key={f.id} className="flex items-center gap-3 px-5 py-3">
            <div className="min-w-0 flex-1">
              <div className="text-sm font-medium">{f.name}</div>
              <div className="truncate text-xs text-muted">{f.kind === 'select' ? `List: ${f.options.join(', ')}` : 'Text'}</div>
            </div>
            <Button size="xs" variant="ghost" onClick={() => open(f)}>
              Edit
            </Button>
            <Button size="xs" variant="ghost" icon={<Trash className="h-3.5 w-3.5" />} aria-label={`Delete field ${f.name}`} onClick={() => run('d', () => del(`/fields/${f.id}`).then(refresh), 'Field deleted')} />
          </div>
        ))}
      </div>
      {editing && (
        <Dialog
          open
          onClose={() => setEditing(null)}
          title={editing.id ? 'Edit field' : 'New field'}
          size="sm"
          footer={
            <>
              <Button variant="ghost" onClick={() => setEditing(null)}>
                Cancel
              </Button>
              <Button variant="primary" loading={!!busy} onClick={save}>
                Save field
              </Button>
            </>
          }
        >
          <div className="space-y-4">
            <Field label="Name">
              <Input value={editing.name ?? ''} onChange={(e) => setEditing({ ...editing, name: e.target.value })} placeholder="Status" maxLength={40} aria-label="Field name" />
            </Field>
            <Field label="Type">
              <Select value={editing.kind ?? 'text'} onChange={(e) => setEditing({ ...editing, kind: e.target.value as CustomField['kind'] })} aria-label="Field type">
                <option value="select">A list of choices</option>
                <option value="text">Free text</option>
              </Select>
            </Field>
            {editing.kind === 'select' && (
              <Field label="Choices, separated by commas">
                <Input value={optionsText} onChange={(e) => setOptionsText(e.target.value)} placeholder="New, Waiting, Done" aria-label="Choices" />
              </Field>
            )}
            {editing.id && <p className="text-xs text-muted">Removing a choice keeps it on conversations that already have it.</p>}
          </div>
        </Dialog>
      )}
    </Card>
  );
}

function Filters({ box }: { box: Mailbox }) {
  const q = useQuery({ queryKey: ['filters', box.id], queryFn: () => get<Filter[]>(`/mailboxes/${box.id}/filters`) });
  const [editing, setEditing] = useState<Partial<Filter> | null>(null);
  const { run } = useAction();
  const describe = (f: Filter) => {
    const c = f.conditions;
    const conds = [c.from && `from contains “${c.from}”`, c.to && `to contains “${c.to}”`, c.subject && `subject contains “${c.subject}”`, c.body && `body contains “${c.body}”`, c.hasAttachment && 'has attachment', c.isList && 'is a mailing list']
      .filter(Boolean)
      .join(c.match === 'any' ? ' or ' : ' and ');
    const a = f.actions;
    const acts = [
      a.labelIds?.length && `label ${a.labelIds.map((id) => box.labels.find((l) => l.id === id)?.name).filter(Boolean).join(', ')}`,
      a.folder && `move to ${a.folder}`,
      a.markRead && 'mark read',
      a.star && 'star',
      a.neverSpam && 'never spam',
      a.forwardTo && `forward to ${a.forwardTo}`,
    ]
      .filter(Boolean)
      .join(', ');
    return `If ${conds || '…'} → ${acts || '…'}`;
  };
  return (
    <Card>
      <CardHeader icon={<Funnel className="h-5 w-5" />} title="Rules" action={<Button size="sm" icon={<Plus className="h-4 w-4" />} onClick={() => setEditing({ conditions: { match: 'all' }, actions: {}, enabled: true, name: '' })}>New filter</Button>} />
      <div className="divide-y divide-border">
        {q.data?.length === 0 && <div className="px-5 py-4 text-[13px] text-muted">No filters yet.</div>}
        {q.data?.map((f) => (
          <div key={f.id} className="flex items-center gap-3 px-5 py-3">
            <Switch checked={f.enabled} onChange={(v) => run('t', () => put(`/filters/${f.id}`, { ...f, enabled: v }).then(() => q.refetch()))} />
            <div className="min-w-0 flex-1">
              <div className="text-sm font-medium">{f.name || 'Unnamed filter'}</div>
              <div className="truncate text-xs text-muted">{describe(f)}</div>
            </div>
            <Button size="xs" variant="ghost" onClick={() => setEditing(f)}>
              Edit
            </Button>
            <Button size="xs" variant="ghost" icon={<Trash className="h-3.5 w-3.5" />} onClick={() => run('d', () => del(`/filters/${f.id}`).then(() => q.refetch()))} />
          </div>
        ))}
      </div>
      {editing && <FilterDialog box={box} filter={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); q.refetch(); }} />}
    </Card>
  );
}

function ImportExport({ box }: { box: Mailbox }) {
  const [progress, setProgress] = useState<string | null>(null);
  const [error, setError] = useState('');
  const invalidate = useInvalidate();

  const importFiles = async (files: FileList) => {
    setError('');
    let done = 0;
    let dupes = 0;
    for (const file of Array.from(files)) {
      setProgress(`Importing ${done + 1} of ${files.length}…`);
      try {
        const r = await api<{ status: string }>(`/mailboxes/${box.id}/import`, { raw: file, headers: { 'Content-Type': 'message/rfc822' } });
        if (r.status === 'duplicate') dupes++;
      } catch (e) {
        setError(`${file.name}: ${errorText(e)}`);
      }
      done++;
    }
    setProgress(`Imported ${done - dupes} message${done - dupes === 1 ? '' : 's'}${dupes ? ` (${dupes} already here)` : ''} into Archive.`);
    invalidate(['threads'], ['mailboxes']);
  };

  const exportAll = async () => {
    setError('');
    const files: Record<string, Uint8Array> = {};
    let after = 0;
    let count = 0;
    try {
      for (;;) {
        const page = await get<{ messages: { id: number; subject: string; sent_at: number }[]; next: number | null }>(`/mailboxes/${box.id}/export?after=${after}`);
        for (const m of page.messages) {
          setProgress(`Downloading message ${++count}…`);
          const res = await fetch(`/api/messages/${m.id}/raw`, { credentials: 'same-origin' });
          if (!res.ok) continue;
          const date = new Date(m.sent_at).toISOString().slice(0, 10);
          const name = `${date}-${m.id}-${(m.subject || 'message').replace(/[^\w -]+/g, '').trim().slice(0, 50)}.eml`;
          files[name] = new Uint8Array(await res.arrayBuffer());
        }
        if (!page.next) break;
        after = page.next;
      }
      setProgress('Creating zip…');
      const zip = zipSync(files, { level: 6 });
      downloadBlob(new Blob([zip as BlobPart], { type: 'application/zip' }), `${box.address}-${new Date().toISOString().slice(0, 10)}.zip`);
      setProgress(`Exported ${count} messages.`);
    } catch (e) {
      setError(errorText(e));
      setProgress(null);
    }
  };

  return (
    <Card>
      <CardHeader icon={<Download className="h-5 w-5" />} title="Your mail as .eml files" description="Imported messages go to Archive." />
      <div className="space-y-4 p-5">
        {error && <Alert tone="danger">{error}</Alert>}
        {progress && <Alert tone="neutral">{progress}</Alert>}
        <div className="flex flex-wrap gap-2">
          <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-border bg-surface-2 px-3.5 py-2 text-sm font-medium hover:bg-surface-3">
            <FileUp className="h-4 w-4" /> Import .eml files
            <input type="file" accept=".eml,message/rfc822" multiple hidden onChange={(e) => e.target.files && importFiles(e.target.files)} />
          </label>
          <Button icon={<Download className="h-4 w-4" />} onClick={exportAll}>
            Export as zip
          </Button>
        </div>
        <p className="text-xs text-muted">The export runs in your browser, one message at a time, so it works on the free plan for any size of inbox.</p>
      </div>
    </Card>
  );
}
