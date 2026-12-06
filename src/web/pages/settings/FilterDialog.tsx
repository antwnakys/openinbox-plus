// The new/edit filter dialog. Used in Settings → Filters and from a message's menu ("Filter messages
// like this"), which opens it already filled in with the sender. Its own file so the mail screen can
// load it on demand without the rest of the settings code.
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { post, put } from '../../lib/api';
import { useAction } from '../../lib/hooks';
import type { Mailbox } from '../../lib/types';
import { Button } from '../../components/ui/button';
import { Checkbox, Field, Input, Select } from '../../components/ui/form';
import { Dialog } from '../../components/ui/overlay';

export interface Filter {
  id: number;
  name: string;
  conditions: { match?: 'all' | 'any'; from?: string; to?: string; subject?: string; body?: string; hasAttachment?: boolean; isList?: boolean };
  actions: { labelIds?: number[]; folder?: 'inbox' | 'archive' | 'spam' | 'trash'; markRead?: boolean; star?: boolean; forwardTo?: string; neverSpam?: boolean };
  enabled: boolean;
}

export function FilterDialog({ box, filter, onClose, onSaved }: { box: Mailbox; filter: Partial<Filter>; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState<Partial<Filter>>(filter);
  const { run, busy } = useAction();
  const c = f.conditions ?? {};
  const a = f.actions ?? {};
  const setC = (patch: Partial<Filter['conditions']>) => setF({ ...f, conditions: { ...c, ...patch } });
  const setA = (patch: Partial<Filter['actions']>) => setF({ ...f, actions: { ...a, ...patch } });
  const folders = box.labels.filter((l) => l.kind === 'folder');
  const customFolder = a.folder === 'archive' ? folders.find((fo) => a.labelIds?.includes(fo.id)) : undefined;
  const qc = useQueryClient();
  const save = () =>
    run(
      'save',
      () =>
        (f.id ? put(`/filters/${f.id}`, f) : post(`/mailboxes/${box.id}/filters`, f)).then(() => {
          qc.invalidateQueries({ queryKey: ['filters', box.id] });
          onSaved();
        }),
      'Filter saved',
    );
  return (
    <Dialog open onClose={onClose} title={f.id ? 'Edit filter' : 'New filter'} size="lg" footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" loading={!!busy} onClick={save}>Save filter</Button></>}>
      <div className="space-y-5">
        <Field label="Name">
          <Input value={f.name ?? ''} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Receipts" />
        </Field>
        <div className="space-y-3 rounded-lg border border-border p-4">
          <div className="flex items-center gap-2 text-[13px] font-medium">
            When mail matches
            <Select value={c.match ?? 'all'} onChange={(e) => setC({ match: e.target.value as 'all' | 'any' })} className="h-8 w-auto">
              <option value="all">all</option>
              <option value="any">any</option>
            </Select>
            of these:
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="From contains"><Input value={c.from ?? ''} onChange={(e) => setC({ from: e.target.value || undefined })} /></Field>
            <Field label="To contains"><Input value={c.to ?? ''} onChange={(e) => setC({ to: e.target.value || undefined })} /></Field>
            <Field label="Subject contains"><Input value={c.subject ?? ''} onChange={(e) => setC({ subject: e.target.value || undefined })} /></Field>
            <Field label="Body contains"><Input value={c.body ?? ''} onChange={(e) => setC({ body: e.target.value || undefined })} /></Field>
          </div>
          <div className="flex flex-wrap gap-5">
            <Checkbox label="Has attachments" checked={!!c.hasAttachment} onChange={(v) => setC({ hasAttachment: v || undefined })} />
            <Checkbox label="Is from a mailing list" checked={!!c.isList} onChange={(v) => setC({ isList: v || undefined })} />
          </div>
        </div>
        <div className="space-y-3 rounded-lg border border-border p-4">
          <div className="text-[13px] font-medium">Do this:</div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Move to">
              <Select
                value={customFolder ? `f:${customFolder.id}` : (a.folder ?? '')}
                aria-label="Move to"
                onChange={(e) => {
                  const v = e.target.value;
                  // A custom folder = archive (skip the Inbox) + that folder.
                  const others = (a.labelIds ?? []).filter((id) => !folders.some((f) => f.id === id));
                  if (v.startsWith('f:')) setA({ folder: 'archive', labelIds: [...others, Number(v.slice(2))] });
                  else setA({ folder: (v || undefined) as Filter['actions']['folder'], labelIds: others.length ? others : undefined });
                }}
              >
                <option value="">Keep in Inbox</option>
                <option value="archive">Archive (skip the inbox)</option>
                <option value="spam">Spam</option>
                <option value="trash">Trash</option>
                {folders.map((f) => (
                  <option key={f.id} value={`f:${f.id}`}>
                    Folder: {f.name}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          {box.labels.some((l) => l.kind !== 'folder') && (
            <div>
              <div className="mb-1.5 text-[13px] font-medium">Apply labels</div>
              <div className="flex flex-wrap gap-x-5 gap-y-2" role="group" aria-label="Apply labels">
                {box.labels.filter((l) => l.kind !== 'folder').map((l) => {
                  const on = !!a.labelIds?.includes(l.id);
                  return (
                    <Checkbox
                      key={l.id}
                      label={l.name}
                      checked={on}
                      onChange={(v) => {
                        const next = v ? [...new Set([...(a.labelIds ?? []), l.id])] : (a.labelIds ?? []).filter((x) => x !== l.id);
                        setA({ labelIds: next.length ? next : undefined });
                      }}
                    />
                  );
                })}
              </div>
            </div>
          )}
          <div className="flex flex-wrap gap-5">
            <Checkbox label="Mark as read" checked={!!a.markRead} onChange={(v) => setA({ markRead: v || undefined })} />
            <Checkbox label="Star it" checked={!!a.star} onChange={(v) => setA({ star: v || undefined })} />
            <Checkbox label="Never send to Spam" checked={!!a.neverSpam} onChange={(v) => setA({ neverSpam: v || undefined })} />
          </div>
        </div>
      </div>
    </Dialog>
  );
}
