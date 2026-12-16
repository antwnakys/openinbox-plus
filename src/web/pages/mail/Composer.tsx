import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { EditorContent, Node, useEditor, type Editor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { Placeholder } from '@tiptap/extension-placeholder';
import { Plugin, TextSelection } from '@tiptap/pm/state';
import {
  Bold,
  CalendarClock,
  Check,
  ChevronDown,
  File,
  FileArchive,
  FileImage,
  FileSpreadsheet,
  FileText,
  Forward,
  Italic,
  Link as LinkIcon,
  List,
  Mail,
  ListOrdered,
  Maximize2,
  Minimize2,
  Minus,
  Paperclip,
  Quote,
  Reply,
  SendHorizontal,
  Trash2,
  Type,
  Underline,
  X,
  Mails,
} from 'lucide-react';
import { api, del, errorText, post, put } from '../../lib/api';
import { bytes } from '../../lib/format';
import { useSession } from '../../lib/session';
import { cleanSignature } from '../../lib/sanitize';
import { cn } from '../../lib/utils';
import type { Mailbox } from '../../lib/types';
import { Button, IconButton } from '../../components/ui/button';
import { Input } from '../../components/ui/form';
import { Dialog, Menu, MenuItem, MenuLabel, MenuSeparator, useToast } from '../../components/ui/overlay';
import { Tooltip } from '../../components/ui/tooltip';
import { RecipientInput, type DirectoryEntry } from './RecipientInput';
import { PickTimeDialog } from './PickTimeDialog';
import { AttachFromEmailDialog, type PickableAttachment } from './personal';
import { WalkieTalkie } from '../../components/WalkieTalkie';
import { haptic, usePhone, useVisualViewport } from '../../lib/phone';

export type { ComposeAttachment, ComposeState, SendRequest } from './compose';
export { withSignature } from './compose';
import { isBlankBody, SIGNATURE_MARK, templateBody, withSignature, type ComposeState, type SendRequest } from './compose';
import { fillTemplate, TemplatePicker, type Template } from './templates';

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

// The signature as one block that keeps its own HTML. The editor's schema has no tables, images
// or inline styles, so parsing a designed signature into it would flatten it (#11). The block
// can be deleted but not edited in place; it is cleaned again whenever it is rendered. It is not
// selectable, so a click on it puts the cursor next to it instead of selecting the whole block,
// where the next key typed would replace it.
const SignatureBlock = Node.create({
  name: 'signature',
  group: 'block',
  atom: true,
  selectable: false,
  draggable: false,
  addAttributes() {
    return { html: { default: '', parseHTML: (el) => el.innerHTML, rendered: false } };
  },
  parseHTML() {
    return [{ tag: `div[${SIGNATURE_MARK}]` }];
  },
  renderHTML({ node }) {
    const dom = document.createElement('div');
    dom.setAttribute(SIGNATURE_MARK, '1');
    dom.innerHTML = cleanSignature(node.attrs.html as string);
    return dom;
  },
  // The plain-text part of the message gets the signature too, one line per row or <br>.
  renderText({ node }) {
    const t = document.createElement('template');
    t.innerHTML = cleanSignature(node.attrs.html as string);
    // Line breaks in the HTML source are just spacing; only <br> and blocks make lines.
    const walker = document.createTreeWalker(t.content, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) n.nodeValue = (n.nodeValue ?? '').replace(/\s+/g, ' ');
    t.content.querySelectorAll('br').forEach((br) => br.replaceWith('\n'));
    t.content.querySelectorAll('p, div, tr, li, h1, h2, h3, h4, h5, h6').forEach((el) => el.append('\n'));
    t.content.querySelectorAll('td, th').forEach((el) => el.append('  '));
    return (t.content.textContent ?? '')
      .split('\n')
      .map((line) => line.replace(/\s+/g, ' ').trim())
      .filter(Boolean)
      .join('\n')
      .trim();
  },
  // A click on the signature, or on the empty space under it, writes above it: the cursor goes to
  // the end of the text before the signature. (Under it there's only an empty line the editor adds;
  // text typed there would end up after the signature.)
  addProseMirrorPlugins() {
    return [
      new Plugin({
        props: {
          handleClick(view, pos) {
            const { doc } = view.state;
            let sigStart = -1;
            let sigEnd = -1;
            doc.forEach((child, offset) => {
              if (child.type.name === 'signature') {
                sigStart = offset;
                sigEnd = offset + child.nodeSize;
              }
            });
            if (sigStart <= 0 || pos < sigStart) return false;
            let onlyEmptyAfter = true;
            doc.nodesBetween(sigEnd, doc.content.size, (child) => {
              if (child.isBlock && child.textContent.trim()) onlyEmptyAfter = false;
              return false;
            });
            if (pos >= sigEnd && !onlyEmptyAfter) return false;
            view.dispatch(view.state.tr.setSelection(TextSelection.near(doc.resolve(sigStart), -1)));
            view.focus();
            return true;
          },
        },
      }),
    ];
  },
});

function Toolbar({ editor, onLink }: { editor: Editor | null; onLink: () => void }) {
  if (!editor) return null;
  const btn = (label: string, Icon: typeof Bold, active: boolean, run: () => void) => (
    <Tooltip key={label} content={label}>
      <button
        type="button"
        aria-label={label}
        onMouseDown={(e) => {
          e.preventDefault();
          run();
        }}
        className={cn('grid h-7 w-7 place-items-center rounded-md transition-colors', active ? 'bg-surface-3 text-fg' : 'text-muted hover:bg-surface-2 hover:text-fg')}
      >
        <Icon className="h-[15px] w-[15px]" />
      </button>
    </Tooltip>
  );
  return (
    <>
      {btn('Bold (Ctrl+B)', Bold, editor.isActive('bold'), () => editor.chain().focus().toggleBold().run())}
      {btn('Italic (Ctrl+I)', Italic, editor.isActive('italic'), () => editor.chain().focus().toggleItalic().run())}
      {btn('Underline (Ctrl+U)', Underline, editor.isActive('underline'), () => editor.chain().focus().toggleUnderline().run())}
      {btn('Bulleted list', List, editor.isActive('bulletList'), () => editor.chain().focus().toggleBulletList().run())}
      {btn('Numbered list', ListOrdered, editor.isActive('orderedList'), () => editor.chain().focus().toggleOrderedList().run())}
      {btn('Quote', Quote, editor.isActive('blockquote'), () => editor.chain().focus().toggleBlockquote().run())}
      {btn('Link', LinkIcon, editor.isActive('link'), onLink)}
    </>
  );
}

function fileIcon(name: string) {
  const ext = (name.split('.').pop() ?? '').toLowerCase();
  if (ext === 'pdf') return <FileText className="h-3.5 w-3.5 shrink-0 text-danger" />;
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'heic', 'svg'].includes(ext)) return <FileImage className="h-3.5 w-3.5 shrink-0 text-primary-text" />;
  if (['xls', 'xlsx', 'csv', 'ods'].includes(ext)) return <FileSpreadsheet className="h-3.5 w-3.5 shrink-0 text-success" />;
  if (['zip', 'gz', 'tar', 'rar', '7z'].includes(ext)) return <FileArchive className="h-3.5 w-3.5 shrink-0 text-warning" />;
  return <File className="h-3.5 w-3.5 shrink-0 text-muted" />;
}

const small = 'h-[26px] w-[26px] [&>svg]:h-3.5 [&>svg]:w-3.5';

export function Composer({
  initial,
  mailboxes,
  variant,
  onClose,
  onSend,
  onPopOut,
}: {
  initial: ComposeState;
  mailboxes: Mailbox[];
  variant: 'inline' | 'floating';
  onClose: () => void;
  onSend: (r: SendRequest) => void;
  // Inline only: continue this message in a floating composer.
  onPopOut?: (s: ComposeState) => void;
}) {
  const { data: session } = useSession();
  const toast = useToast();
  const sendable = useMemo(() => mailboxes.filter((m) => m.canSend), [mailboxes]);
  const fromOptions = useMemo(
    () => sendable.flatMap((m) => m.addresses.map((a) => ({ mailboxId: m.id, address: a.address, label: `${a.displayName || m.displayName || ''} <${a.address}>`.trim() }))),
    [sendable],
  );
  // Intercom senders, like WinguSuite: internal mail to other inboxes of this server, sent from one
  // of the user's inboxes (each inbox has its own Intercom folder). Shown as their own group.
  const intercomOptions = useMemo(
    () => sendable.map((m) => ({ value: `intercom:${m.id}`, mailboxId: m.id, address: m.address, label: m.address })),
    [sendable],
  );
  const [directory, setDirectory] = useState<DirectoryEntry[] | undefined>(undefined);
  const [state, setState] = useState<ComposeState>(initial);
  // People of this server, for the To/Cc/Bcc fields while writing an Intercom message.
  useEffect(() => {
    if (!state.intercom || directory) return;
    api<DirectoryEntry[]>('/intercom/directory').then(setDirectory, () => setDirectory([]));
  }, [state.intercom, directory]);
  const [showCc, setShowCc] = useState(initial.cc.length > 0 || initial.bcc.length > 0);
  const [saved, setSaved] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [expanded, setExpanded] = useState(false);
  const [minimized, setMinimized] = useState(false);
  const [linkOpen, setLinkOpen] = useState(false);
  const [linkUrl, setLinkUrl] = useState('');
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [formatting, setFormatting] = useState(false);
  // Phones: the floating composer becomes a full-screen sheet sized to the space above the keyboard.
  const phone = usePhone() && variant === 'floating';
  const viewport = useVisualViewport(phone);
  const draftId = useRef<number | undefined>(initial.draftId);
  const dirty = useRef(false);
  const saving = useRef<Promise<number | undefined> | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  // "Attach from email": files reused from other mail, by attachment id (no upload).
  const [pickFiles, setPickFiles] = useState(false);
  const [pickTemplate, setPickTemplate] = useState(false);
  // A template fills an empty message (keeping the signature) or goes in at the cursor.
  const insertTemplate = (raw: Template) => {
    const ctx = { to: state.to[0], myName: session?.user?.name || mailboxes.find((m) => m.id === state.mailboxId)?.displayName || '' };
    const t = { ...raw, html: fillTemplate(raw.html, ctx), subject: fillTemplate(raw.subject, ctx).replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"') };
    if (!state.subject.trim() && t.subject) update({ subject: t.subject });
    if (!editor) return;
    if (isBlankBody(editor.getHTML())) {
      const box = mailboxes.find((m) => m.id === state.mailboxId);
      const rest = editor.getHTML().replace(templateBody(editor.getHTML()), '');
      const html = withSignature(t.html + rest, box?.signature ?? '', state.from);
      editor.commands.setContent(html);
      update({ html });
    } else editor.chain().focus().insertContent(t.html).run();
  };
  const attachPicked = (files: PickableAttachment[]) =>
    setState((s) => ({
      ...s,
      attachments: [
        ...s.attachments,
        ...files.filter((f) => !s.attachments.some((a) => a.attachmentId === f.id)).map((f) => ({ key: `pick-${f.id}-${Date.now()}`, attachmentId: f.id, filename: f.filename || 'file', size: f.size })),
      ],
    }));
  const attachmentsOn = session?.storageMode === 'r2';

  const editor = useEditor({
    extensions: [StarterKit.configure({ link: { openOnClick: false, autolink: true, HTMLAttributes: { rel: 'noopener noreferrer' } } }), SignatureBlock, Placeholder.configure({ placeholder: 'Write your message…' })],
    content: initial.html,
    autofocus: variant === 'inline' ? 'start' : false,
    onUpdate: ({ editor: e, transaction }) => {
      // Focusing the editor (autofocus on an inline reply) also reports an update, before the
      // composer is even on screen. Only a changed text is an edit: counting the others saved a
      // draft of every reply that was just opened.
      if (!transaction.docChanged) return;
      dirty.current = true;
      // Read the HTML now: React runs updaters later, when this editor instance may already be
      // destroyed (StrictMode remounts it), and getHTML() on a destroyed editor throws.
      const html = e.getHTML();
      setState((s) => ({ ...s, html }));
    },
  });

  const update = (patch: Partial<ComposeState>) => {
    dirty.current = true;
    setState((s) => ({ ...s, ...patch }));
  };

  const payload = useCallback(
    (s: ComposeState) => ({
      mailboxId: s.mailboxId,
      from: s.from,
      to: s.to,
      cc: s.cc,
      bcc: s.bcc,
      subject: s.subject,
      html: s.html,
      text: editor?.getText({ blockSeparator: '\n\n' }),
      replyToMessageId: s.replyToMessageId ?? null,
      attachmentIds: s.attachments.filter((a) => a.attachmentId).map((a) => a.attachmentId!),
      uploadIds: s.attachments.filter((a) => a.uploadId && !a.attachmentId).map((a) => a.uploadId!),
      intercom: !!s.intercom,
    }),
    [editor],
  );

  const save = useCallback(
    async (s: ComposeState): Promise<number | undefined> => {
      if (saving.current) await saving.current.catch(() => undefined);
      const run = (async () => {
        setSaved('saving');
        try {
          type Saved = { id: number; attachments: { id: number; uploadId: string | null }[] };
          const r = draftId.current ? await put<Saved>(`/drafts/${draftId.current}`, payload(s)) : await post<Saved>('/drafts', payload(s));
          draftId.current = r.id;
          dirty.current = false;
          setSaved('saved');
          // Uploads are now attachments of the draft; remember their ids so later saves keep them.
          setState((cur) => ({
            ...cur,
            attachments: cur.attachments.map((a) => {
              const match = a.uploadId ? r.attachments.find((x) => x.uploadId === a.uploadId) : undefined;
              return match ? { ...a, attachmentId: match.id } : a;
            }),
          }));
          return r.id;
        } catch (e) {
          setSaved('error');
          throw e;
        }
      })();
      saving.current = run;
      try {
        return await run;
      } finally {
        saving.current = null;
      }
    },
    [payload],
  );

  // Autosave 1.5 s after the last change.
  useEffect(() => {
    if (!dirty.current) return;
    const t = setTimeout(() => {
      if (state.to.length || state.subject || (editor && !editor.isEmpty)) save(state).catch(() => undefined);
    }, 1500);
    return () => clearTimeout(t);
  }, [state, save, editor]);

  const send = async (sendAt?: number | null) => {
    if (!state.to.length && !state.cc.length && !state.bcc.length) return toast.error('Add at least one recipient.');
    if (state.attachments.some((a) => a.progress !== undefined && a.progress < 100)) return toast.error('Wait for attachments to finish uploading.');
    if (!state.subject.trim() && !window.confirm('Send without a subject?')) return;
    try {
      const id = (dirty.current || !draftId.current ? await save(state) : draftId.current)!;
      onSend({ state: { ...state, draftId: id }, draftId: id, sendAt });
      onClose();
    } catch (e) {
      toast.error(errorText(e));
    }
  };

  const discard = async () => {
    if (draftId.current) await del(`/drafts/${draftId.current}`).catch(() => undefined);
    else for (const a of state.attachments) if (a.uploadId) await del(`/uploads/${a.uploadId}`).catch(() => undefined);
    onClose();
  };

  const close = async () => {
    if (dirty.current && (state.to.length || state.subject || (editor && !editor.isEmpty))) {
      await save(state).catch(() => undefined);
      toast.info('Draft saved');
    }
    onClose();
  };

  const upload = async (files: FileList | File[]) => {
    if (!attachmentsOn) return toast.error('Attachments are off. An admin can enable them in Admin > Integrations.');
    for (const file of Array.from(files)) {
      if (file.size > 20 * 1024 * 1024) {
        toast.error(`${file.name} is larger than 20 MB.`);
        continue;
      }
      const key = `${Date.now()}-${file.name}`;
      setState((s) => ({ ...s, attachments: [...s.attachments, { key, filename: file.name, size: file.size, progress: 0 }] }));
      try {
        const r = await api<{ id: string }>('/uploads', { raw: file, headers: { 'Content-Type': file.type || 'application/octet-stream', 'X-Filename': encodeURIComponent(file.name) } });
        dirty.current = true;
        setState((s) => ({ ...s, attachments: s.attachments.map((a) => (a.key === key ? { ...a, uploadId: r.id, progress: 100 } : a)) }));
      } catch (e) {
        toast.error(`${file.name}: ${errorText(e)}`);
        setState((s) => ({ ...s, attachments: s.attachments.filter((a) => a.key !== key) }));
      }
    }
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    if (e.dataTransfer.files.length) upload(e.dataTransfer.files);
  };

  const changeFrom = (value: string) => {
    const ic = intercomOptions.find((o) => o.value === value);
    const opt = ic ?? fromOptions.find((o) => o.address === value);
    if (!opt) return;
    const box = mailboxes.find((m) => m.id === opt.mailboxId);
    const html = withSignature(editor?.getHTML() ?? state.html, box?.signature ?? '', opt.address);
    editor?.commands.setContent(html);
    update({ from: opt.address, mailboxId: opt.mailboxId, html, intercom: !!ic });
  };

  const applyLink = () => {
    if (!editor) return;
    if (!linkUrl) editor.chain().focus().unsetLink().run();
    else editor.chain().focus().extendMarkRange('link').setLink({ href: /^(https?:|mailto:)/i.test(linkUrl) ? linkUrl : `https://${linkUrl}` }).run();
    setLinkOpen(false);
    setLinkUrl('');
  };

  const presets = (() => {
    const d = new Date();
    const tomorrow8 = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 8, 0);
    const tomorrow13 = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 13, 0);
    const monday = new Date(d.getFullYear(), d.getMonth(), d.getDate() + (((8 - d.getDay()) % 7) || 7), 8, 0);
    return [
      { label: 'Tomorrow morning', at: tomorrow8 },
      { label: 'Tomorrow afternoon', at: tomorrow13 },
      { label: 'Monday morning', at: monday },
    ];
  })();

  // Inline replies can move to a floating composer; the draft is saved first so nothing is lost.
  const popOut = async () => {
    if (!onPopOut) return;
    try {
      const id = dirty.current || !draftId.current ? await save(state) : draftId.current;
      onPopOut({ ...state, key: `pop-${id}-${Date.now()}`, draftId: id });
      onClose();
    } catch (e) {
      toast.error(errorText(e));
    }
  };

  const inline = variant === 'inline';
  const tight = inline ? 'h-7 w-7 [&>svg]:h-[15px] [&>svg]:w-[15px]' : undefined;
  const linkHandler = () => {
    setLinkUrl(editor?.getAttributes('link').href ?? '');
    setLinkOpen(true);
  };

  const ccToggle = !showCc && (
    <button type="button" className="shrink-0 text-[12.5px] text-faint hover:text-fg" onClick={() => setShowCc(true)}>
      Cc Bcc
    </button>
  );
  const fromRow = (!inline || fromOptions.length + intercomOptions.length > 1) && (
    <>
      <div className="flex h-10 shrink-0 items-center gap-2.5 border-b border-border px-4 text-[13px]">
        <span className="w-11 shrink-0 text-faint">From</span>
        <select
          value={state.intercom ? `intercom:${state.mailboxId}` : state.from}
          onChange={(e) => changeFrom(e.target.value)}
          aria-label="From"
          className="select-chevron h-full min-w-0 flex-1 bg-transparent pr-6 outline-none [background-position:right_0_center]"
        >
          {intercomOptions.length > 0 && (
            <optgroup label="Intercom" className="bg-surface text-faint">
              {intercomOptions.map((o) => (
                <option key={o.value} value={o.value} className="bg-surface text-fg">
                  Intercom · {o.label}
                </option>
              ))}
            </optgroup>
          )}
          {intercomOptions.length > 0 ? (
            <optgroup label="Email" className="bg-surface text-faint">
              {fromOptions.map((o) => (
                <option key={o.address} value={o.address} className="bg-surface text-fg">
                  {o.label}
                </option>
              ))}
            </optgroup>
          ) : (
            fromOptions.map((o) => (
              <option key={o.address} value={o.address} className="bg-surface text-fg">
                {o.label}
              </option>
            ))
          )}
        </select>
      </div>
      {state.intercom && (
        <div className="shrink-0 border-b border-border bg-primary-soft px-4 py-1.5 text-[12.5px] text-primary-text" data-testid="intercom-hint">
          Intercom: write people's nickname or name in To. The message stays on your mail server.
        </div>
      )}
    </>
  );
  const attachmentList = state.attachments.length > 0 && (
    <div className="flex flex-wrap gap-2 px-4 pb-3">
      {state.attachments.map((a) => {
        const uploading = a.progress !== undefined && a.progress < 100;
        return (
          <span key={a.key} className={cn('relative inline-flex h-8 max-w-full items-center gap-2 overflow-hidden rounded-lg border border-border pr-1.5 pl-2.5 text-[12.5px]', uploading ? 'bg-surface-2' : 'bg-surface')}>
            {fileIcon(a.filename)}
            <span className="max-w-48 truncate">{a.filename}</span>
            <span className="shrink-0 text-faint">{uploading ? 'Uploading…' : bytes(a.size)}</span>
            <button
              type="button"
              className="grid h-5 w-5 place-items-center rounded text-faint hover:bg-surface-2 hover:text-fg"
              onClick={() => {
                if (a.uploadId && !a.attachmentId) del(`/uploads/${a.uploadId}`).catch(() => undefined);
                update({ attachments: state.attachments.filter((x) => x.key !== a.key) });
              }}
              aria-label="Remove attachment"
            >
              <X className="h-[13px] w-[13px]" />
            </button>
            {uploading && <span className="absolute bottom-0 left-0 h-0.5 w-3/5 animate-pulse bg-primary" />}
          </span>
        );
      })}
    </div>
  );
  const sendButton = (
    <div className={cn('flex shrink-0 rounded-lg bg-primary text-[13px] font-medium text-primary-fg shadow-card', inline ? 'h-8' : 'h-[34px]')}>
      <button type="button" onClick={() => send()} className={cn('flex items-center gap-[7px] rounded-l-lg hover:bg-primary-hover', inline ? 'px-3' : 'px-3.5')}>
        <SendHorizontal className="h-3.5 w-3.5" />
        Send
      </button>
      <span className="w-px bg-white/20" />
      <Menu
        align="start"
        className="bottom-full mb-1 w-[280px]"
        trigger={({ onClick, open }) => (
          <button type="button" onClick={onClick} className={cn('grid h-full place-items-center rounded-r-lg hover:bg-primary-hover', inline ? 'w-7' : 'w-[30px]', open && 'bg-primary-hover')} aria-label="Send later">
            <ChevronDown className="h-3.5 w-3.5" />
          </button>
        )}
      >
        <MenuLabel>Send later</MenuLabel>
        {presets.map((p) => (
          <MenuItem key={p.label} onClick={() => send(p.at.getTime())} hint={p.at.toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' })}>
            {p.label}
          </MenuItem>
        ))}
        <MenuSeparator />
        <MenuItem icon={<CalendarClock />} onClick={() => setScheduleOpen(true)}>
          Pick date and time…
        </MenuItem>
      </Menu>
    </div>
  );
  const attachButton = (
    <>
      <IconButton
        label={attachmentsOn ? 'Attach files' : 'Attachments are off (enable R2 in Admin)'}
        disabled={!attachmentsOn}
        onClick={() => fileInput.current?.click()}
        icon={<Paperclip />}
        className={tight}
      />
      <IconButton label="Attach from email" onClick={() => setPickFiles(true)} icon={<Mails />} className={tight} />
      <IconButton label="Templates" onClick={() => setPickTemplate(true)} icon={<FileText />} className={tight} />
    </>
  );
  const status = (
    <span className="mr-1.5 flex items-center gap-[5px] text-xs text-faint">
      {saved === 'saved' && <Check className="h-3 w-3" />}
      {saved === 'saving' ? 'Saving…' : saved === 'saved' ? 'Saved' : saved === 'error' ? <span className="text-danger">Not saved</span> : null}
    </span>
  );
  const discardButton = <IconButton label="Discard draft" onClick={discard} icon={<Trash2 />} className={tight} />;

  const frame = (children: ReactNode, className: string, style?: React.CSSProperties) => (
    <div
      className={cn('flex min-h-0 flex-col', dragging && 'ring-2 ring-primary ring-inset', className)}
      style={style}
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={onDrop}
      onKeyDown={(e) => {
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
          e.preventDefault();
          send();
        }
      }}
    >
      {children}
      <input ref={fileInput} type="file" multiple hidden onChange={(e) => e.target.files && upload(e.target.files)} />
      <AttachFromEmailDialog open={pickFiles} onClose={() => setPickFiles(false)} onPick={attachPicked} />
      <TemplatePicker
        open={pickTemplate}
        onClose={() => setPickTemplate(false)}
        onInsert={insertTemplate}
        current={{ subject: state.subject, html: editor ? templateBody(editor.getHTML()) : state.html }}
        mailboxId={state.mailboxId}
        mailboxes={mailboxes}
      />
      <Dialog
        open={linkOpen}
        onClose={() => setLinkOpen(false)}
        title="Insert link"
        size="sm"
        footer={
          <>
            <Button onClick={() => setLinkOpen(false)}>Cancel</Button>
            <Button variant="primary" onClick={applyLink}>
              Apply
            </Button>
          </>
        }
      >
        <div className="relative">
          <LinkIcon className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-faint" />
          <Input value={linkUrl} onChange={(e) => setLinkUrl(e.target.value)} placeholder="https://example.com" className="pl-8" onKeyDown={(e) => e.key === 'Enter' && applyLink()} />
        </div>
      </Dialog>
      <PickTimeDialog
        open={scheduleOpen}
        onClose={() => setScheduleOpen(false)}
        title="Send later"
        description="Sent within a minute of the chosen time, even with OpenInbox closed."
        confirmLabel="Schedule send"
        onPick={(at) => send(at)}
      />
    </div>
  );

  if (inline) {
    const KindIcon = state.title === 'Forward' ? Forward : Reply;
    return frame(
      <>
        <div className="flex min-h-11 items-start gap-2 border-b border-border pr-3 pl-4">
          <KindIcon className="mt-[14px] h-[15px] w-[15px] shrink-0 text-faint" />
          <RecipientInput label="To" value={state.to} onChange={(to) => update({ to })} directory={state.intercom ? directory : undefined} autoFocus={!state.to.length} bare trailing={ccToggle} />
          {onPopOut && <IconButton label="Open in a window" onClick={popOut} icon={<Maximize2 />} className={cn('mt-[9px]', small)} />}
        </div>
        {showCc && (
          <>
            <RecipientInput label="Cc" value={state.cc} onChange={(cc) => update({ cc })} directory={state.intercom ? directory : undefined} />
            <RecipientInput label="Bcc" value={state.bcc} onChange={(bcc) => update({ bcc })} directory={state.intercom ? directory : undefined} />
          </>
        )}
        {fromRow}
        <div className="editor editor-compact scroll-thin max-h-[50vh] min-h-0 overflow-y-auto">
          <EditorContent editor={editor} />
        </div>
        {attachmentList}
        <div className="flex flex-wrap items-center gap-0.5 border-t border-border px-3 py-2">
          {sendButton}
          <span className="mx-2 h-[18px] w-px bg-border max-sm:hidden" />
          <div className="flex items-center max-sm:hidden">
            <Toolbar editor={editor} onLink={linkHandler} />
          </div>
          {attachButton}
          <div className="flex-1" />
          {status}
          {discardButton}
        </div>
      </>,
      'rounded-xl border border-border-strong bg-surface shadow-pop',
    );
  }

  const heading = state.title ?? 'New message';

  if (phone) {
    const keyboard = !!viewport && viewport.height < window.innerHeight - 80;
    return frame(
      <>
        <div className="flex h-[52px] shrink-0 items-center gap-1 border-b border-border px-1">
          <button type="button" onClick={close} className="h-11 rounded-full px-3 text-[17px] text-primary-text active:opacity-60">
            Cancel
          </button>
          <span className="min-w-0 flex-1 truncate text-center text-[17px] font-semibold">{heading}</span>
          <Menu
            className="w-[280px]"
            trigger={({ onClick }) => (
              <button type="button" onClick={onClick} className="grid h-11 w-11 place-items-center rounded-full text-muted active:bg-surface-2" aria-label="Send later">
                <CalendarClock className="h-[21px] w-[21px]" />
              </button>
            )}
          >
            <MenuLabel>Send later</MenuLabel>
            {presets.map((p) => (
              <MenuItem key={p.label} onClick={() => send(p.at.getTime())} hint={p.at.toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' })}>
                {p.label}
              </MenuItem>
            ))}
            <MenuSeparator />
            <MenuItem icon={<CalendarClock />} onClick={() => setScheduleOpen(true)}>
              Pick date and time…
            </MenuItem>
          </Menu>
          <button
            type="button"
            onClick={() => send()}
            className="mr-1.5 grid h-10 w-10 place-items-center rounded-full bg-primary text-primary-fg shadow-card active:scale-95"
            aria-label="Send"
          >
            <SendHorizontal className="h-[19px] w-[19px]" />
          </button>
        </div>
        <div className="phone-scroll min-h-0 flex-1">
          {/* Email or Intercom (internal mail to people on this server), one tap apart. */}
          {intercomOptions.length > 0 && fromOptions.length > 0 && (
            <div className="border-b border-border px-4 py-2">
              <div className="grid grid-cols-2 gap-1 rounded-xl bg-surface-2 p-1" role="radiogroup" aria-label="Message type">
                {(
                  [
                    [false, 'Email', <Mail key="m" />],
                    [true, 'Intercom', <WalkieTalkie key="w" />],
                  ] as const
                ).map(([ic, label, icon]) => {
                  const on = !!state.intercom === ic;
                  return (
                    <button
                      key={label}
                      type="button"
                      role="radio"
                      aria-checked={on}
                      onClick={() => {
                        if (on) return;
                        haptic('selection');
                        if (ic) changeFrom(intercomOptions.find((o) => o.mailboxId === state.mailboxId)?.value ?? intercomOptions[0].value);
                        else changeFrom(fromOptions.find((o) => o.mailboxId === state.mailboxId)?.address ?? fromOptions[0].address);
                      }}
                      className={cn('flex h-9 items-center justify-center gap-1.5 rounded-[9px] text-[15px] font-medium [&>svg]:h-4 [&>svg]:w-4', on ? 'bg-surface text-fg shadow-card' : 'text-muted')}
                    >
                      {icon}
                      {label}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
          {fromRow}
          <RecipientInput label="To" value={state.to} onChange={(to) => update({ to })} directory={state.intercom ? directory : undefined} autoFocus={!state.to.length} trailing={ccToggle} />
          {showCc && (
            <>
              <RecipientInput label="Cc" value={state.cc} onChange={(cc) => update({ cc })} directory={state.intercom ? directory : undefined} />
              <RecipientInput label="Bcc" value={state.bcc} onChange={(bcc) => update({ bcc })} directory={state.intercom ? directory : undefined} />
            </>
          )}
          <input
            value={state.subject}
            onChange={(e) => update({ subject: e.target.value })}
            placeholder="Subject"
            aria-label="Subject"
            className="h-12 w-full shrink-0 border-b border-border bg-transparent px-4 text-[16px] font-medium outline-none placeholder:font-normal placeholder:text-faint"
          />
          <div className="editor min-h-[200px]" onClick={() => editor?.commands.focus()}>
            <EditorContent editor={editor} />
          </div>
          {attachmentList}
        </div>
        {formatting && (
          <div className="flex h-11 shrink-0 items-center gap-px overflow-x-auto border-t border-border px-2">
            <Toolbar editor={editor} onLink={linkHandler} />
          </div>
        )}
        <div className="flex h-12 shrink-0 items-center gap-0.5 border-t border-border px-1.5">
          <IconButton
            label={attachmentsOn ? 'Attach files' : 'Attachments are off (enable R2 in Admin)'}
            disabled={!attachmentsOn}
            onClick={() => fileInput.current?.click()}
            icon={<Paperclip />}
            className="h-11 w-11 [&>svg]:h-[21px] [&>svg]:w-[21px]"
          />
          <IconButton label="Attach from email" onClick={() => setPickFiles(true)} icon={<Mails />} className="h-11 w-11 [&>svg]:h-[21px] [&>svg]:w-[21px]" />
          <IconButton label="Templates" onClick={() => setPickTemplate(true)} icon={<FileText />} className="h-11 w-11 [&>svg]:h-[21px] [&>svg]:w-[21px]" />
          <IconButton
            label="Formatting"
            onClick={() => {
              haptic('selection');
              setFormatting((f) => !f);
            }}
            icon={<Type className={cn(formatting && 'text-primary-text')} />}
            className="h-11 w-11 [&>svg]:h-[21px] [&>svg]:w-[21px]"
          />
          <div className="flex-1" />
          {status}
          <IconButton label="Discard draft" onClick={discard} icon={<Trash2 />} className="h-11 w-11 [&>svg]:h-[21px] [&>svg]:w-[21px]" />
        </div>
      </>,
      'phone-compose pointer-events-auto fixed inset-x-0 top-0 z-50 bg-surface animate-sheet-up',
      {
        height: viewport ? viewport.height : '100%',
        transform: viewport?.top ? `translateY(${viewport.top}px)` : undefined,
        paddingTop: 'env(safe-area-inset-top)',
        paddingBottom: keyboard ? 0 : 'env(safe-area-inset-bottom)',
      },
    );
  }

  if (minimized)
    return (
      <div
        className="pointer-events-auto flex h-10 w-[280px] max-w-full cursor-pointer items-center gap-1 rounded-t-[10px] border border-b-0 border-border-strong bg-surface pr-1.5 pl-3.5 text-[13px] shadow-pop"
        onClick={() => setMinimized(false)}
      >
        <span className="min-w-0 flex-1 truncate font-semibold">
          {draftId.current ? 'Draft' : heading}
          {state.subject && <span className="font-normal text-muted"> · {state.subject}</span>}
        </span>
        <IconButton
          label="Expand"
          onClick={(e) => {
            e.stopPropagation();
            setMinimized(false);
            setExpanded(true);
          }}
          icon={<Maximize2 />}
          className={small}
        />
        <IconButton
          label="Close"
          onClick={(e) => {
            e.stopPropagation();
            close();
          }}
          icon={<X />}
          className={small}
        />
      </div>
    );

  return frame(
    <>
      <div className="flex h-[42px] shrink-0 items-center gap-1 border-b border-border pr-2 pl-4 text-[13px]">
        <span className="min-w-0 flex-1 truncate font-semibold">{heading}</span>
        <IconButton label="Minimize" onClick={() => setMinimized(true)} icon={<Minus />} className={small} />
        <IconButton label={expanded ? 'Shrink' : 'Expand'} onClick={() => setExpanded((x) => !x)} icon={expanded ? <Minimize2 /> : <Maximize2 />} className={small} />
        <IconButton label="Close" onClick={close} icon={<X />} className={small} />
      </div>
      {fromRow}
      <RecipientInput label="To" value={state.to} onChange={(to) => update({ to })} directory={state.intercom ? directory : undefined} autoFocus={!state.to.length} trailing={ccToggle} />
      {showCc && (
        <>
          <RecipientInput label="Cc" value={state.cc} onChange={(cc) => update({ cc })} directory={state.intercom ? directory : undefined} />
          <RecipientInput label="Bcc" value={state.bcc} onChange={(bcc) => update({ bcc })} directory={state.intercom ? directory : undefined} />
        </>
      )}
      <input
        value={state.subject}
        onChange={(e) => update({ subject: e.target.value })}
        placeholder="Subject"
        aria-label="Subject"
        className="h-10 shrink-0 border-b border-border bg-transparent px-4 text-[13px] font-medium outline-none placeholder:font-normal placeholder:text-faint"
      />
      <div className="flex h-[38px] shrink-0 items-center gap-px border-b border-border px-2.5">
        <Toolbar editor={editor} onLink={linkHandler} />
      </div>
      <div className={cn('editor scroll-thin min-h-0 flex-1 overflow-y-auto', !expanded && 'max-h-[40vh]')}>
        <EditorContent editor={editor} />
      </div>
      {attachmentList}
      <div className="flex shrink-0 items-center gap-0.5 border-t border-border px-3 py-2.5">
        {sendButton}
        <span className="mx-2.5 font-mono text-[11px] font-medium text-faint max-sm:hidden">{isMac ? '⌘↵' : 'Ctrl ↵'}</span>
        {attachButton}
        <div className="flex-1" />
        {status}
        {discardButton}
      </div>
    </>,
    cn(
      'pointer-events-auto border border-border-strong bg-surface shadow-pop animate-slide-up',
      expanded ? 'fixed inset-2 z-40 rounded-xl sm:inset-10' : 'max-h-[85vh] w-screen rounded-t-xl border-b-0 sm:w-[560px]',
    ),
  );
}
