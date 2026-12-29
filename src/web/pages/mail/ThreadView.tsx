import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router';
import {
  AlarmClock,
  Archive,
  ArrowLeft,
  Ban,
  CalendarClock,
  ChevronDown,
  ChevronLeft,
  ChevronUp,
  CircleX,
  Clock,
  Download,
  Ellipsis,
  File,
  FileArchive,
  FileImage,
  FileSpreadsheet,
  FileText,
  Forward,
  Inbox,
  Info,
  Lock,
  Mail,
  OctagonAlert,
  Paperclip as PaperclipIcon,
  Pencil,
  Radar,
  Reply,
  ReplyAll,
  RotateCw,
  ShieldCheck,
  Star,
  StickyNote,
  Tag,
  Trash2,
  TriangleAlert,
  UserCheck,
  UserRound,
  Funnel,
  MailMinus,
  BellPlus,
  Hash,
  Printer,
  Eye,
  Link2,
  History,
  Folder,
  FolderInput,
  Copy,
} from 'lucide-react';
import { del, get, post, errorText } from '../../lib/api';
import { bytes, dateTime12, displayName, formatAddress, fullDate, listDate, timeAgo } from '../../lib/format';
import { forwardHtml, ownAddresses, quoteHtml, replyFrom, replyRecipients, sentStatus, snoozePresets } from '../../lib/mail';
import { splitQuoted } from '../../lib/sanitize';
import { textToSafeHtml } from '../../lib/linkify';
import { useSession, useUser } from '../../lib/session';
import { cn, storageGet, storageSet } from '../../lib/utils';
import type { Attachment, Mailbox, Message, ThreadDetail, TrackingEvent, TrackingSummary } from '../../lib/types';
import { folderTree, labelChip, labelDot } from './labels';
import { Button, IconButton } from '../../components/ui/button';
import { Avatar, Badge, PageSpinner } from '../../components/ui/misc';
import { ConfirmDialog, Dialog, Menu, MenuItem, MenuLabel, MenuSeparator, useAnnounce, useToast } from '../../components/ui/overlay';
import { Textarea } from '../../components/ui/form';
import { Tooltip } from '../../components/ui/tooltip';
import { MailFrame } from './MailFrame';
import { InviteCard } from './InviteCard';
import { RemindDialog, ThreadReminders } from './personal';
import { LinkDialog, ThreadFields, ThreadLinks } from './organize';
import { HistoryDialog, PresenceBanner, usePresence, useReplyingElsewhere } from './team';
import { mailId } from '../../../shared/mailid';
import { inApp } from '../../lib/phone';

// The filter dialog loads only when someone opens it from a message's menu.
const UNSUB_KEY = 'oi.unsubscribed';
const FilterDialog = lazy(() => import('../settings/FilterDialog').then((m) => ({ default: m.FilterDialog })));
import { isCalendarAttachment } from '../../../shared/ics';
import { WalkieTalkie } from '../../components/WalkieTalkie';
import { withSignature, type ComposeState, type SendRequest } from './compose';
import { Composer } from './LazyComposer';
import { PickTimeDialog } from './PickTimeDialog';
import { useThread, useThreadActions, useUndoMove, type Action } from './data';

type ReplyKind = 'reply' | 'replyAll' | 'forward';

export interface ThreadNav {
  index: number;
  total: number;
  prev?: () => void;
  next?: () => void;
}

// Keyboard moves between messages, and Enter / o expands or collapses the focused one.
export interface MessageRequest {
  kind: 'next' | 'prev' | 'first' | 'last' | 'toggle';
  nonce: number;
}

const sep = <span className="mx-1.5 h-[18px] w-px shrink-0 bg-border" />;
const mobileIcon = 'h-11 w-11 [&>svg]:h-[19px] [&>svg]:w-[19px]';

function timeHint(at: number): string {
  return new Date(at).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' });
}

function useMembers(mailboxId: number, enabled: boolean) {
  return useQuery({
    queryKey: ['members', mailboxId],
    queryFn: () => get<{ members: { userId: number; name: string; email: string }[] }>(`/mailboxes/${mailboxId}/members`).then((r) => r.members),
    enabled,
    staleTime: 5 * 60_000,
  });
}

export function ThreadView({
  threadId,
  mailboxes,
  onBack,
  onSend,
  onOpenDraft,
  replyRequest,
  messageRequest,
  nav,
  phone,
  backLabel,
}: {
  threadId: number;
  mailboxes: Mailbox[];
  onBack: () => void;
  onSend: (r: SendRequest) => void;
  onOpenDraft: (s: ComposeState) => void;
  replyRequest: { kind: ReplyKind; nonce: number } | null;
  messageRequest: MessageRequest | null;
  nav?: ThreadNav;
  // Phone layout (lib/phone.ts): replies open full screen, and the back button names the list.
  phone?: boolean;
  backLabel?: string;
}) {
  const { data, isLoading, error } = useThread(threadId);
  const act = useThreadActions();
  const undoMove = useUndoMove();
  const toast = useToast();
  const announce = useAnnounce();
  const heading = useRef<HTMLHeadingElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const refocus = useRef<number | null>(null);
  const qc = useQueryClient();
  const [expanded, setExpanded] = useState<Set<number>>(new Set());
  const [compose, setCompose] = useState<ComposeState | null>(null);
  const [pickSnooze, setPickSnooze] = useState(false);
  // Remind me: the whole conversation, or one message of it (from that message's menu).
  const [remind, setRemind] = useState<{ messageId?: number } | null>(null);
  const [linking, setLinking] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const own = useMemo(() => ownAddresses(mailboxes), [mailboxes]);
  const mailbox = mailboxes.find((m) => m.id === data?.thread.mailboxId);
  const user = useUser();
  // Shared inboxes: who else is looking at or replying to this conversation.
  const navigate = useNavigate();
  const replyingElsewhere = useReplyingElsewhere(threadId);
  const presence = usePresence(threadId, mailbox?.kind === 'shared', !!compose || replyingElsewhere);
  const [history, setHistory] = useState(false);

  // Open the latest and unread messages; mark the thread read once shown.
  useEffect(() => {
    if (!data) return;
    const msgs = data.messages.filter((m) => m.status !== 'draft');
    setExpanded(new Set([...msgs.filter((m) => !m.isRead).map((m) => m.id), msgs[msgs.length - 1]?.id].filter(Boolean) as number[]));
    if (data.thread.unreadCount > 0) act([threadId, ...(data.copies ?? []).map((c) => c.id)], 'read').catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data?.thread.id]);

  useEffect(() => {
    setCompose(null);
  }, [threadId]);

  const startReply = (m: Message, kind: ReplyKind) => {
    if (!mailbox) return;
    const from = replyFrom(m, mailbox);
    const { to, cc } = kind === 'forward' ? { to: [], cc: [] } : replyRecipients(m, kind === 'replyAll', own);
    const body = kind === 'forward' ? forwardHtml(m) : quoteHtml(m);
    const next: ComposeState = {
      threadId: data?.thread.id,
      key: `${kind}-${m.id}-${Date.now()}`,
      mailboxId: mailbox.id,
      from,
      to,
      cc,
      bcc: [],
      subject: kind === 'forward' ? (/^fwd?:/i.test(m.subject) ? m.subject : `Fwd: ${m.subject}`) : /^re:/i.test(m.subject) ? m.subject : `Re: ${m.subject}`,
      html: withSignature(body, mailbox.signature, from),
      replyToMessageId: kind === 'forward' ? null : m.id,
      // Replies in an Intercom thread stay internal; forwards are ordinary email.
      intercom: kind !== 'forward' && !!data?.thread.intercom,
      attachments: kind === 'forward' ? m.attachments.filter((a) => a.stored && !a.inline).map((a) => ({ key: `att-${a.id}`, attachmentId: a.id, filename: a.filename, size: a.size })) : [],
      title: kind === 'forward' ? 'Forward' : kind === 'replyAll' ? 'Reply all' : 'Reply',
    };
    // On a phone, writing happens in the full-screen composer.
    if (phone) return onOpenDraft(next);
    setCompose(next);
    setTimeout(() => document.getElementById('oi-reply')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }), 50);
  };

  // Keyboard shortcuts r / a / f come from the page.
  useEffect(() => {
    if (!replyRequest || !data) return;
    const last = [...data.messages].reverse().find((m) => m.status !== 'draft');
    if (last && data.canSend) startReply(last, replyRequest.kind);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [replyRequest?.nonce]);

  // Reading starts at the subject: focus moves there when the conversation opens.
  const loaded = data?.thread.id;
  useEffect(() => {
    if (loaded) heading.current?.focus();
  }, [loaded]);

  const messageAt = (i: number) => list.current?.querySelector<HTMLElement>(`[data-message-index="${i}"]`);
  const toggle = (id: number, index: number) => {
    // Expanding or collapsing swaps the element, so keyboard focus is put back on the message.
    if (messageAt(index)?.contains(document.activeElement)) refocus.current = index;
    setExpanded((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  };
  useEffect(() => {
    if (refocus.current === null) return;
    list.current?.querySelector<HTMLElement>(`[data-message-index="${refocus.current}"]`)?.focus();
    refocus.current = null;
  }, [expanded]);

  // ↑ ↓ j k Home End and Enter / o come from the page.
  useEffect(() => {
    if (!messageRequest || !data) return;
    const msgs = data.messages.filter((m) => m.status !== 'draft');
    const at = msgs.findIndex((_, i) => messageAt(i)?.contains(document.activeElement));
    const { kind } = messageRequest;
    if (kind === 'toggle') {
      if (at >= 0) toggle(msgs[at].id, at);
      return;
    }
    const next = kind === 'first' ? 0 : kind === 'last' ? msgs.length - 1 : kind === 'next' ? at + 1 : at - 1;
    if (kind === 'prev' && at <= 0) heading.current?.focus();
    else if (next < msgs.length) messageAt(next)?.focus();
    else announce('No more messages');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messageRequest?.nonce]);

  if (isLoading) return <PageSpinner />;
  if (error || !data) return <div className="p-8 text-center text-sm text-muted">{error ? errorText(error) : 'Conversation not found.'}</div>;

  const t = data.thread;
  // The same email in your other inboxes: archive, read, delete… apply to every copy.
  const allIds = [t.id, ...(data.copies ?? []).map((c) => c.id)];
  const run = (action: Action, opts: Parameters<typeof act>[2] = {}, label?: string, leave = true) => {
    // Undo puts the conversation back in the folder it came from.
    const undo = undoMove(allIds);
    act(action === 'move' || action === 'label' || action === 'unlabel' || action === 'assign' ? [t.id] : allIds, action, opts)
      .then(() => {
        if (label)
          toast.success(label, ['archive', 'trash', 'spam', 'snooze'].includes(action) ? { label: 'Undo', onClick: () => (action === 'snooze' ? act(allIds, 'unsnooze') : undo()).catch(() => undefined) } : undefined);
      })
      .catch((e) => toast.error(errorText(e)));
    if (leave) onBack();
  };
  const labels = (mailbox?.labels ?? []).filter((l) => l.kind !== 'folder');
  const folders = (mailbox?.labels ?? []).filter((l) => l.kind === 'folder');
  const inFolder = folders.find((f) => t.labels.includes(f.id));
  const folderItems = folderTree(folders).map(({ folder: f, depth }) => (
    <MenuItem key={f.id} icon={<Folder className="h-4 w-4" />} checked={inFolder?.id === f.id} onClick={() => run('move', { labelId: f.id }, `Moved to ${f.name}`)}>
      <span className="flex items-center gap-1.5" style={depth ? { paddingLeft: depth * 12 } : undefined}>
        {f.name}
        {f.personal && <Lock className="h-3 w-3 text-faint" aria-label="Only you" />}
      </span>
    </MenuItem>
  ));
  const drafts = data.messages.filter((m) => m.status === 'draft');
  const messages = data.messages.filter((m) => m.status !== 'draft');
  const isShared = mailbox?.kind === 'shared';
  const last = messages[messages.length - 1];
  const inInbox = t.folder === 'inbox' && !t.snoozedUntil;

  const archiveButton = (cls?: string) =>
    inInbox ? (
      <IconButton label="Archive" shortcut="E" onClick={() => run('archive', {}, 'Archived')} icon={<Archive />} className={cls} />
    ) : (
      <IconButton label="Move to Inbox" onClick={() => run('inbox', {}, 'Moved to Inbox')} icon={<Inbox />} className={cls} />
    );
  const deleteButton = (cls?: string) =>
    t.folder === 'trash' ? (
      <IconButton label="Delete forever" onClick={() => setConfirmDelete(true)} icon={<Trash2 className="text-danger" />} className={cls} />
    ) : (
      <IconButton label="Delete" shortcut="#" onClick={() => run('trash', {}, 'Moved to Trash')} icon={<Trash2 />} className={cls} />
    );
  const snoozeMenu = (mobile?: boolean) => (
    <Menu
      align={mobile ? 'end' : 'start'}
      className="w-[250px]"
      trigger={({ onClick, open }) =>
        mobile ? (
          <IconButton label="Snooze" onClick={onClick} icon={<AlarmClock />} className={mobileIcon} />
        ) : (
          <Tooltip content="Snooze">
            <button type="button" onClick={onClick} aria-label="Snooze" className={cn('flex h-[30px] items-center gap-[3px] rounded-[7px] px-1.5 text-muted hover:bg-surface-2 hover:text-fg', open && 'bg-surface-2 text-fg')}>
              <AlarmClock className="h-4 w-4" />
              <ChevronDown className="h-3 w-3 text-faint" />
            </button>
          </Tooltip>
        )
      }
    >
      <MenuLabel>Snooze until</MenuLabel>
      {snoozePresets().map((p) => (
        <MenuItem key={p.label} onClick={() => run('snooze', { until: p.at }, `Snoozed until ${listDate(p.at)}`)} hint={timeHint(p.at)}>
          {p.label}
        </MenuItem>
      ))}
      <MenuSeparator />
      <MenuItem icon={<CalendarClock />} onClick={() => setPickSnooze(true)}>
        Pick date and time…
      </MenuItem>
      {t.snoozedUntil && <MenuItem onClick={() => run('unsnooze', {}, 'Unsnoozed', false)}>Unsnooze</MenuItem>}
    </Menu>
  );
  const labelItems = labels.map((l) => {
    const on = t.labels.includes(l.id);
    return (
      <MenuItem key={l.id} icon={<span className="mx-[3.5px] block h-2 w-2 rounded-full" style={labelDot(l.color)} />} checked={on} onClick={() => run(on ? 'unlabel' : 'label', { labelId: l.id }, undefined, false)}>
        <span className="flex items-center gap-1.5">
          {l.name}
          {l.personal && <Lock className="h-3 w-3 text-faint" aria-label="Only you" />}
        </span>
      </MenuItem>
    );
  });

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Desktop toolbar */}
      <div className="hidden h-12 shrink-0 items-center gap-0.5 border-b border-border px-3 md:flex">
        <IconButton label="Back" shortcut="U" onClick={onBack} icon={<ArrowLeft />} />
        {sep}
        {archiveButton()}
        {t.folder === 'spam' ? (
          <IconButton label="Not spam" onClick={() => run('notspam', {}, 'Moved to Inbox')} icon={<ShieldCheck />} />
        ) : (
          <IconButton label="Report spam" shortcut="!" onClick={() => run('spam', {}, 'Marked as spam')} icon={<OctagonAlert />} />
        )}
        {deleteButton()}
        {sep}
        <IconButton label="Mark unread" shortcut="⇧U" onClick={() => run('unread', {}, undefined)} icon={<Mail />} />
        {snoozeMenu()}
        <IconButton label="Remind me" onClick={() => setRemind({})} icon={<BellPlus />} />
        <IconButton label="Link conversation" onClick={() => setLinking(true)} icon={<Link2 />} />
        <IconButton label="History" onClick={() => setHistory(true)} icon={<History />} />
        {folders.length > 0 && (
          <Menu
            align="start"
            trigger={({ onClick, open }) => (
              <Tooltip content="Move to folder">
                <button type="button" onClick={onClick} aria-label="Move to folder" className={cn('flex h-[30px] items-center gap-[3px] rounded-[7px] px-1.5 text-muted hover:bg-surface-2 hover:text-fg', open && 'bg-surface-2 text-fg')}>
                  <FolderInput className="h-4 w-4" />
                  <ChevronDown className="h-3 w-3 text-faint" />
                </button>
              </Tooltip>
            )}
          >
            <MenuLabel>Move to folder</MenuLabel>
            {folderItems}
            {inFolder && (
              <>
                <MenuSeparator />
                <MenuItem icon={<Inbox />} onClick={() => run('inbox', {}, 'Moved to Inbox')}>
                  Back to Inbox
                </MenuItem>
              </>
            )}
          </Menu>
        )}
        {labels.length > 0 && (
          <Menu
            align="start"
            trigger={({ onClick, open }) => (
              <Tooltip content="Labels">
                <button type="button" onClick={onClick} aria-label="Labels" className={cn('flex h-[30px] items-center gap-[3px] rounded-[7px] px-1.5 text-muted hover:bg-surface-2 hover:text-fg', open && 'bg-surface-2 text-fg')}>
                  <Tag className="h-4 w-4" />
                  <ChevronDown className="h-3 w-3 text-faint" />
                </button>
              </Tooltip>
            )}
          >
            <MenuLabel>Labels</MenuLabel>
            {labelItems}
          </Menu>
        )}
        {isShared && <AssignMenu assignedTo={t.assignedTo} mailboxId={t.mailboxId} onAssign={(userId) => run('assign', { userId }, userId ? 'Assigned' : 'Unassigned', false)} />}
        <div className="flex-1" />
        {nav && nav.total > 1 && (
          <>
            <span className="mr-1 text-xs text-faint tabular-nums">
              {nav.index + 1} of {nav.total}
            </span>
            <IconButton label="Previous" shortcut="K" onClick={nav.prev} disabled={!nav.prev} icon={<ChevronUp />} />
            <IconButton label="Next" shortcut="J" onClick={nav.next} disabled={!nav.next} icon={<ChevronDown />} />
            {sep}
          </>
        )}
        <IconButton label={t.starred ? 'Unstar' : 'Star'} shortcut="S" onClick={() => run(t.starred ? 'unstar' : 'star', {}, undefined, false)} icon={<Star className={cn(t.starred && 'fill-[oklch(0.78_0.16_78)] text-[oklch(0.78_0.16_78)]')} />} />
      </div>

      {/* Mobile toolbar: 44px targets, the rest in More */}
      <div className="flex h-[52px] shrink-0 items-center bg-bg px-1 shadow-[0_1px_0_var(--border)] md:hidden">
        {phone ? (
          <button type="button" onClick={onBack} className="flex h-11 min-w-0 items-center gap-0.5 rounded-full pr-2.5 pl-1 text-[17px] text-primary-text active:opacity-60" aria-label="Back">
            <ChevronLeft className="h-7 w-7 shrink-0" strokeWidth={2.2} />
            <span className="max-w-[120px] truncate">{backLabel ?? 'Back'}</span>
          </button>
        ) : (
          <IconButton label="Back" onClick={onBack} icon={<ArrowLeft className="text-fg" />} className={mobileIcon} />
        )}
        <div className="flex-1" />
        {archiveButton(mobileIcon)}
        {deleteButton(mobileIcon)}
        {phone && <IconButton label="Mark unread" onClick={() => run('unread', {}, undefined)} icon={<Mail />} className={mobileIcon} />}
        {snoozeMenu(true)}
        {isShared && <AssignMenu mobile assignedTo={t.assignedTo} mailboxId={t.mailboxId} onAssign={(userId) => run('assign', { userId }, userId ? 'Assigned' : 'Unassigned', false)} />}
        <Menu trigger={({ onClick }) => <IconButton label="More" onClick={onClick} icon={<Ellipsis />} className={mobileIcon} />}>
          <MenuItem icon={<Star />} onClick={() => run(t.starred ? 'unstar' : 'star', {}, undefined, false)}>
            {t.starred ? 'Unstar' : 'Star'}
          </MenuItem>
          <MenuItem icon={<Mail />} onClick={() => run('unread', {}, undefined)}>
            Mark unread
          </MenuItem>
          <MenuItem icon={<BellPlus />} onClick={() => setRemind({})}>
            Remind me
          </MenuItem>
          <MenuItem icon={<Link2 />} onClick={() => setLinking(true)}>
            Link conversation
          </MenuItem>
          <MenuItem icon={<History />} onClick={() => setHistory(true)}>
            History
          </MenuItem>
          {t.folder === 'spam' ? (
            <MenuItem icon={<ShieldCheck />} onClick={() => run('notspam', {}, 'Moved to Inbox')}>
              Not spam
            </MenuItem>
          ) : (
            <MenuItem icon={<OctagonAlert />} onClick={() => run('spam', {}, 'Marked as spam')}>
              Report spam
            </MenuItem>
          )}
          {folders.length > 0 && (
            <>
              <MenuSeparator />
              <MenuLabel>Move to folder</MenuLabel>
              {folderItems}
            </>
          )}
          {labels.length > 0 && (
            <>
              <MenuSeparator />
              <MenuLabel>Labels</MenuLabel>
              {labelItems}
            </>
          )}
        </Menu>
      </div>

      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">
        <div className={cn('mx-auto flex max-w-[860px] flex-col gap-3 pt-[18px] pb-10 md:px-9 md:pt-7', phone ? 'px-0 pb-6' : 'px-3.5')}>
          <div className={cn('pb-2 md:px-0.5', phone ? 'px-4' : 'px-1')}>
            <div className="flex items-start gap-2">
              <h1 ref={heading} tabIndex={-1} className={cn('min-w-0 flex-1 outline-none leading-[1.3] font-semibold tracking-[-0.02em] break-words text-pretty md:text-[22px]', phone ? 'text-[23px] font-bold' : 'text-xl')}>{t.subject || '(no subject)'}</h1>
              {phone && (
                <button type="button" aria-label={t.starred ? 'Unstar' : 'Star'} onClick={() => run(t.starred ? 'unstar' : 'star', {}, undefined, false)} className="-mt-1 -mr-1.5 grid h-11 w-11 shrink-0 place-items-center rounded-full active:bg-surface-2">
                  <Star className={cn('h-[22px] w-[22px]', t.starred ? 'fill-[oklch(0.78_0.16_78)] text-[oklch(0.78_0.16_78)]' : 'text-faint')} />
                </button>
              )}
            </div>
            {(t.labels.length > 0 || t.folder === 'spam' || t.snoozedUntil || t.intercom || (mailbox && mailboxes.length > 1)) && (
              <div className="mt-2.5 flex flex-wrap gap-1.5">
                {t.labels.map((id) => {
                  const l = labels.find((x) => x.id === id);
                  return l ? (
                    <span key={id} className="label-chip inline-flex h-[22px] items-center gap-1.5 rounded-md px-2 text-xs font-medium" style={labelChip(l.color)} title={l.personal ? 'Only you see this label' : undefined}>
                      <span className="h-[7px] w-[7px] rounded-full" style={labelDot(l.color)} />
                      {l.name}
                      {l.personal && <Lock className="h-3 w-3 opacity-70" aria-label="Only you" />}
                    </span>
                  ) : null;
                })}
                {t.intercom && (
                  <Badge tone="primary">
                    <WalkieTalkie /> Intercom
                  </Badge>
                )}
                {t.folder === 'spam' && (
                  <Badge tone="warning">
                    <OctagonAlert /> Spam
                  </Badge>
                )}
                {t.snoozedUntil && (
                  <Badge tone="primary">
                    <Clock /> Snoozed until {listDate(t.snoozedUntil)} {new Date(t.snoozedUntil).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}
                  </Badge>
                )}
                {mailbox && mailboxes.length > 1 && (
                  <Badge>
                    <Inbox /> {mailbox.address}
                  </Badge>
                )}
                {(data.copies ?? []).map((c) => {
                  const box = mailboxes.find((m) => m.id === c.mailboxId);
                  return box ? (
                    <button key={c.id} type="button" onClick={() => navigate(`/mail/all/allmail/${c.id}`)} className="rounded-md hover:opacity-80" title={`The same email in ${box.address}`} data-testid="also-in">
                      <Badge>
                        <Copy /> Also in {box.address}
                      </Badge>
                    </button>
                  ) : null;
                })}
              </div>
            )}
          </div>

          <PresenceBanner others={presence.data} replying={!!compose} phone={phone} />
          {mailbox?.fields && mailbox.fields.length > 0 && <ThreadFields threadId={t.id} fields={mailbox.fields} phone={phone} />}
          <ThreadLinks threadId={t.id} mailboxes={mailboxes} phone={phone} />
          <div className={cn(phone && 'px-4')}>
            <ThreadReminders threadId={t.id} phone={phone} />
          </div>
          {messages.length > 0 && (
            <div ref={list} className={cn('bg-surface', phone ? 'border-y border-border' : 'rounded-xl border border-border shadow-card')}>
              {messages.map((m, i) => (
                <MessageItem
                  key={m.id}
                  message={m}
                  index={i}
                  total={messages.length}
                  own={own}
                  expanded={expanded.has(m.id)}
                  onToggle={() => toggle(m.id, i)}
                  canSend={data.canSend}
                  mailboxId={t.mailboxId}
                  mailbox={mailbox}
                  onReply={(kind) => startReply(m, kind)}
                  onChanged={() => qc.invalidateQueries({ queryKey: ['thread', threadId] })}
                  onRemind={() => setRemind({ messageId: m.id })}
                  phone={phone}
                />
              ))}
            </div>
          )}

          {drafts.map((d) => (
            <button
              key={d.id}
              type="button"
              onClick={() =>
                onOpenDraft({
                  key: `draft-${d.id}`,
                  draftId: d.id,
                  mailboxId: t.mailboxId,
                  from: d.from.address,
                  to: d.to,
                  cc: d.cc,
                  bcc: d.bcc,
                  subject: d.subject,
                  html: d.html ?? `<p>${d.text}</p>`,
                  replyToMessageId: null,
                  intercom: !!d.intercom,
                  attachments: d.attachments.map((a) => ({ key: `a-${a.id}`, attachmentId: a.id, filename: a.filename, size: a.size })),
                  title: 'Draft',
                })
              }
              className="flex h-[42px] w-full items-center gap-2.5 rounded-[10px] border border-dashed border-[color-mix(in_oklch,var(--danger)_45%,transparent)] bg-[color-mix(in_oklch,var(--danger-soft)_60%,transparent)] px-4 text-left text-[13px] transition-colors hover:bg-danger-soft"
            >
              <Pencil className="h-3.5 w-3.5 text-danger" />
              <span className="font-semibold text-danger">Draft</span>
              <span className="text-faint">·</span>
              <span className="min-w-0 flex-1 truncate text-muted">{d.snippet || 'Empty draft'}</span>
              <span className="text-xs text-faint tabular-nums">{dateTime12(d.sentAt)}</span>
            </button>
          ))}

          {isShared && <Notes threadId={t.id} notes={data.notes} currentUserId={user?.id} />}

          <div id="oi-reply">
            {compose ? (
              <Composer key={compose.key} initial={compose} mailboxes={mailboxes} variant="inline" onClose={() => setCompose(null)} onSend={onSend} onPopOut={onOpenDraft} />
            ) : (
              data.canSend &&
              last && (
                <div className="hidden gap-2 pt-1 md:flex">
                  {(
                    [
                      ['reply', 'Reply', <Reply />, 'R'],
                      ['replyAll', 'Reply all', <ReplyAll />, 'A'],
                      ['forward', 'Forward', <Forward />, 'F'],
                    ] as [ReplyKind, string, ReactNode, string][]
                  ).map(([kind, label, icon, key]) => (
                    <Button key={kind} icon={icon} onClick={() => startReply(last, kind)} aria-keyshortcuts={key.toLowerCase()} className="px-3 [&>svg]:h-[15px] [&>svg]:w-[15px] [&>svg]:text-muted">
                      {label}
                      <span aria-hidden className="font-mono text-[11px] font-medium text-faint">
                        {key}
                      </span>
                    </Button>
                  ))}
                </div>
              )
            )}
          </div>
        </div>
      </div>

      {/* Mobile reply bar */}
      {!compose && data.canSend && last && (
        <div className="grid shrink-0 grid-cols-3 gap-2 border-t border-border bg-bg/95 px-3 pt-2 pb-[max(env(safe-area-inset-bottom),10px)] md:hidden">
          {(
            [
              ['reply', 'Reply', <Reply key="r" />],
              ['replyAll', 'Reply all', <ReplyAll key="a" />],
              ['forward', 'Forward', <Forward key="f" />],
            ] as [ReplyKind, string, ReactNode][]
          ).map(([kind, label, icon], i) => (
            <button
              key={kind}
              type="button"
              onClick={() => startReply(last, kind)}
              className={cn(
                'flex h-12 items-center justify-center gap-2 rounded-full text-[15px] font-semibold active:scale-[0.97] [&>svg]:h-[18px] [&>svg]:w-[18px]',
                i === 0 ? 'bg-primary text-primary-fg' : 'bg-surface text-fg shadow-[inset_0_0_0_1px_var(--border)]',
              )}
            >
              {icon}
              {label}
            </button>
          ))}
        </div>
      )}

      <HistoryDialog open={history} onClose={() => setHistory(false)} threadId={t.id} />
      <LinkDialog open={linking} onClose={() => setLinking(false)} threadId={t.id} />
      <RemindDialog open={remind !== null} onClose={() => setRemind(null)} threadId={t.id} messageId={remind?.messageId} />
      <PickTimeDialog
        open={pickSnooze}
        onClose={() => setPickSnooze(false)}
        title="Snooze until"
        description="The conversation leaves the inbox and comes back at this time."
        confirmLabel="Snooze"
        onPick={(at) => run('snooze', { until: at }, `Snoozed until ${listDate(at)}`)}
      />
      <ConfirmDialog open={confirmDelete} onClose={() => setConfirmDelete(false)} icon={<Trash2 />} danger title="Delete this conversation forever?" confirmLabel="Delete forever" onConfirm={() => run('delete', {}, 'Deleted forever')}>
        Every message in it is removed. This can't be undone.
      </ConfirmDialog>
    </div>
  );
}

function AssignMenu({ assignedTo, mailboxId, onAssign, mobile }: { assignedTo: number | null; mailboxId: number; onAssign: (userId: number | null) => void; mobile?: boolean }) {
  const [wanted, setWanted] = useState(false);
  const user = useUser();
  // Names are needed to label someone else's assignment, or once the menu opens.
  const members = useMembers(mailboxId, wanted || (!!assignedTo && assignedTo !== user?.id));
  const assignee = assignedTo === user?.id ? 'Me' : members.data?.find((m) => m.userId === assignedTo)?.name?.split(' ')[0];
  return (
    <Menu
      align={mobile ? 'end' : 'start'}
      trigger={({ onClick, open }) => {
        const click = () => {
          onClick();
          setWanted(true);
        };
        if (mobile) return <IconButton label="Assign" onClick={click} icon={<UserCheck className={cn(assignedTo && 'text-primary-text')} />} className={mobileIcon} />;
        return assignedTo ? (
          <Tooltip content="Assign">
            <button type="button" onClick={click} className="ml-0.5 flex h-[30px] items-center gap-1.5 rounded-[7px] bg-primary-soft pr-2 pl-1.5 text-[12.5px] font-medium text-primary-text">
              <UserCheck className="h-[15px] w-[15px]" />
              {assignee ?? 'Assigned'}
              <ChevronDown className="h-3 w-3 opacity-70" />
            </button>
          </Tooltip>
        ) : (
          <Tooltip content="Assign">
            <button type="button" onClick={click} aria-label="Assign" className={cn('flex h-[30px] items-center gap-[3px] rounded-[7px] px-1.5 text-muted hover:bg-surface-2 hover:text-fg', open && 'bg-surface-2 text-fg')}>
              <UserRound className="h-4 w-4" />
              <ChevronDown className="h-3 w-3 text-faint" />
            </button>
          </Tooltip>
        );
      }}
    >
      <MenuLabel>Assign to</MenuLabel>
      {user && (
        <MenuItem onClick={() => onAssign(user.id)} checked={assignedTo === user.id}>
          Me
        </MenuItem>
      )}
      {(members.data ?? [])
        .filter((m) => m.userId !== user?.id)
        .map((m) => (
          <MenuItem key={m.userId} onClick={() => onAssign(m.userId)} checked={assignedTo === m.userId}>
            {m.name || m.email}
          </MenuItem>
        ))}
      {assignedTo && (
        <>
          <MenuSeparator />
          <MenuItem onClick={() => onAssign(null)}>Unassign</MenuItem>
        </>
      )}
    </Menu>
  );
}

function Notes({ threadId, notes, currentUserId }: { threadId: number; notes: ThreadDetail['notes']; currentUserId?: number }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const qc = useQueryClient();
  const toast = useToast();
  const add = async () => {
    if (!text.trim()) return;
    setBusy(true);
    try {
      await post(`/threads/${threadId}/notes`, { body: text });
      setText('');
      qc.invalidateQueries({ queryKey: ['thread', threadId] });
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="rounded-xl border border-[color-mix(in_oklch,var(--warning)_28%,transparent)] bg-warning-soft px-4 py-3.5">
      <div className="flex items-center gap-2 text-[13px]">
        <StickyNote className="h-[15px] w-[15px] text-warning" />
        <span className="font-semibold">Internal notes</span>
        <span className="text-muted">· only your team sees these</span>
        <Lock className="ml-auto h-[13px] w-[13px] text-warning" />
      </div>
      {notes.length > 0 && (
        <div className="mt-3.5 flex flex-col gap-3">
          {notes.map((n) => (
            <div key={n.id} className="flex gap-2.5">
              <Avatar name={n.name} address={n.name} size={24} />
              <div className="min-w-0 flex-1">
                <div className="flex items-baseline gap-2 text-[12.5px]">
                  <span className="font-semibold">
                    {n.name}
                    {n.userId === currentUserId && <span className="font-normal text-muted"> (you)</span>}
                  </span>
                  <span className="text-faint tabular-nums">{dateTime12(n.createdAt)}</span>
                  {n.userId === currentUserId && (
                    <button type="button" className="ml-auto text-xs text-muted hover:text-danger" onClick={() => del(`/notes/${n.id}`).then(() => qc.invalidateQueries({ queryKey: ['thread', threadId] }))}>
                      Delete
                    </button>
                  )}
                </div>
                <div className="text-[13px] leading-[1.55] whitespace-pre-wrap text-pretty">{n.body}</div>
              </div>
            </div>
          ))}
        </div>
      )}
      <div className="mt-3 flex items-end gap-2">
        <Textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') add();
          }}
          placeholder="Add a note for your team…"
          className="min-h-[38px] border-[color-mix(in_oklch,var(--warning)_22%,var(--border))] py-2"
          rows={1}
        />
        <Button onClick={add} loading={busy} disabled={!text.trim()} className="h-[38px]">
          Add
        </Button>
      </div>
    </div>
  );
}

function authOk(m: Message): boolean {
  return m.auth.dmarc === 'pass' || (m.auth.dkim === 'pass' && m.auth.spf === 'pass');
}

const SOURCES: Record<TrackingEvent['source'], { label: string; tone: 'success' | 'primary' | 'neutral' | 'warning' }> = {
  human: { label: 'Person', tone: 'success' },
  proxy: { label: 'Mail proxy', tone: 'primary' },
  apple: { label: 'Apple Mail prefetch', tone: 'neutral' },
  scanner: { label: 'Scanner or bot', tone: 'warning' },
};

// Opens and clicks of a sent message. Machine hits (Apple Mail prefetching, link scanners) are
// counted apart, since they only show that the message arrived.
function TrackingLine({ id, t }: { id: number; t: TrackingSummary }) {
  const [open, setOpen] = useState(false);
  const events = useQuery({ queryKey: ['tracking', id], queryFn: () => get<{ events: TrackingEvent[] }>(`/messages/${id}/tracking`), enabled: open });
  const machines = t.machineOpens + t.machineClicks;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pb-1 pl-16 text-[12.5px] text-muted md:pl-[68px]">
      <Radar className="h-3.5 w-3.5 text-faint" />
      <span className={cn(t.opened > 0 && 'font-medium text-success')}>{t.opened ? `Opened ${t.opened}×, last ${timeAgo(t.lastOpenedAt!)}` : 'Not opened yet'}</span>
      {t.links.length > 0 && <span className={cn(t.clicked > 0 && 'font-medium text-success')}>{t.clicked ? `${t.clicked} ${t.clicked === 1 ? 'click' : 'clicks'}` : 'No clicks'}</span>}
      {machines > 0 && <span className="text-faint">+{machines} by machines</span>}
      <button type="button" onClick={() => setOpen(true)} className="text-primary-text hover:underline">
        Details
      </button>
      <Dialog open={open} onClose={() => setOpen(false)} title="Opens and clicks" description="People are counted apart from machines: Apple Mail loads images of every message it receives, and security scanners follow links before anyone reads them.">
        <div className="space-y-4 text-[13px]">
          {t.links.length > 0 && (
            <div className="divide-y divide-border rounded-lg border border-border">
              {t.links.map((l) => (
                <div key={l.url} className="flex items-center gap-3 px-3 py-2">
                  <span className="min-w-0 flex-1 truncate font-mono text-[12px]" title={l.url}>
                    {l.url}
                  </span>
                  <span className="shrink-0 tabular-nums text-muted">{l.clicks} {l.clicks === 1 ? 'click' : 'clicks'}</span>
                </div>
              ))}
            </div>
          )}
          {events.data?.events.length === 0 && <div className="text-muted">Nothing yet.</div>}
          <div className="divide-y divide-border">
            {events.data?.events.map((e, i) => (
              <div key={i} className="flex items-start gap-3 py-2">
                <span className="w-12 shrink-0 font-medium capitalize">{e.kind}</span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge tone={SOURCES[e.source].tone}>{SOURCES[e.source].label}</Badge>
                    {e.country && <span className="text-muted">{e.country}</span>}
                    {e.url && <span className="truncate font-mono text-[12px] text-muted">{e.url}</span>}
                  </div>
                  {e.userAgent && <div className="truncate text-xs text-faint" title={e.userAgent}>{e.userAgent}</div>}
                </div>
                <span className="shrink-0 text-xs text-muted tabular-nums" title={fullDate(e.at)}>
                  {timeAgo(e.at)}
                </span>
              </div>
            ))}
          </div>
        </div>
      </Dialog>
    </div>
  );
}

function AuthBadge({ m }: { m: Message }) {
  if (m.direction === 'out' || (!m.auth.spf && !m.auth.dkim && !m.auth.dmarc)) return null;
  const ok = authOk(m);
  const rows: [string, string | null][] = [
    ['SPF', m.auth.spf],
    ['DKIM', m.auth.dkim],
    ['DMARC', m.auth.dmarc],
  ];
  return (
    <Tooltip
      rich
      content={
        <div className="flex w-44 flex-col gap-1.5">
          {rows.map(([k, v]) => (
            <div key={k} className="flex justify-between">
              <span>{k}</span>
              <span className={cn('font-semibold', v && v !== 'pass' && v !== 'none' && 'text-[oklch(0.8_0.15_60)]')}>{v ?? 'n/a'}</span>
            </div>
          ))}
        </div>
      }
    >
      <span tabIndex={0} className={cn('inline-flex h-5 items-center gap-1 rounded-full pr-[7px] pl-[5px] text-[11.5px] font-medium', ok ? 'bg-success-soft text-success max-md:px-[4px]' : 'bg-warning-soft text-warning')}>
        {ok ? <ShieldCheck className="h-3 w-3" /> : <TriangleAlert className="h-3 w-3" />}
        <span className={cn(ok && 'max-md:sr-only')}>{ok ? 'Verified sender' : 'Unverified sender'}</span>
      </span>
    </Tooltip>
  );
}

// File-type tile for attachment chips.
function fileKind(a: Attachment): { Icon: typeof File; cls: string; label: string } {
  const ext = (a.filename.split('.').pop() ?? '').toLowerCase();
  const type = a.contentType.toLowerCase();
  const label = (ext && ext.length <= 4 ? ext : type.split('/')[1] ?? 'file').toUpperCase();
  if (type === 'application/pdf' || ext === 'pdf') return { Icon: FileText, cls: 'bg-danger-soft text-danger', label };
  if (type.startsWith('image/')) return { Icon: FileImage, cls: 'bg-primary-soft text-primary-text', label };
  if (/sheet|excel|csv/.test(type) || ['xls', 'xlsx', 'csv', 'ods'].includes(ext)) return { Icon: FileSpreadsheet, cls: 'bg-success-soft text-success', label };
  if (/zip|compressed|tar|rar|7z/.test(type) || ['zip', 'gz', 'tar', 'rar', '7z'].includes(ext)) return { Icon: FileArchive, cls: 'bg-warning-soft text-warning', label };
  if (type.startsWith('text/') || /word|document/.test(type)) return { Icon: FileText, cls: 'bg-surface-2 text-muted', label };
  return { Icon: File, cls: 'bg-surface-2 text-muted', label };
}

function AttachmentChip({ a }: { a: Attachment }) {
  const { Icon, cls, label } = fileKind(a);
  const name = a.filename || 'attachment';
  if (!a.stored)
    return (
      <span className="flex h-[46px] max-w-full items-center gap-2.5 rounded-[10px] border border-dashed border-border-strong pr-3.5 pl-1.5 text-muted max-md:w-full" title="Not stored: attachments are off (text-only mode)">
        <span className="grid h-[34px] w-[34px] shrink-0 place-items-center rounded-[7px] bg-surface-2 text-faint">
          <Icon className="h-4 w-4" />
        </span>
        <span className="flex min-w-0 flex-col leading-tight">
          <span className="truncate text-[13px] font-medium">{name}</span>
          <span className="text-[11.5px] text-faint">{bytes(a.size)} · not stored</span>
        </span>
      </span>
    );
  return (
    <a
      href={`/api/attachments/${a.id}`}
      className="group flex h-[46px] max-w-full items-center gap-2.5 rounded-[10px] border border-border bg-surface pr-3.5 pl-1.5 transition-shadow hover:border-primary hover:ring-3 hover:ring-primary-soft max-md:w-full md:max-w-72"
      title={`Download ${name}`}
    >
      <span className={cn('grid h-[34px] w-[34px] shrink-0 place-items-center rounded-[7px]', cls)}>
        <Icon className="h-4 w-4" />
      </span>
      <span className="flex min-w-0 flex-1 flex-col leading-tight">
        <span className="truncate text-[13px] font-medium">{name}</span>
        <span className="text-[11.5px] text-faint">
          {label} · {bytes(a.size)}
        </span>
      </span>
      <Download className="ml-1.5 h-[15px] w-[15px] shrink-0 text-primary-text opacity-0 transition-opacity group-hover:opacity-100 max-md:text-muted max-md:opacity-100" />
    </a>
  );
}

function MessageItem({
  message: m,
  index,
  total,
  own,
  expanded,
  onToggle,
  canSend,
  mailboxId,
  mailbox,
  onReply,
  onChanged,
  onRemind,
  phone,
}: {
  message: Message;
  index: number;
  total: number;
  own: Set<string>;
  expanded: boolean;
  onToggle: () => void;
  canSend: boolean;
  mailboxId: number;
  mailbox?: Mailbox;
  onReply: (kind: ReplyKind) => void;
  onChanged: () => void;
  onRemind?: () => void;
  phone?: boolean;
}) {
  const { data: session } = useSession();
  const toast = useToast();
  const trusted = storageGet<string[]>('oi.trusted', []);
  const [allowImages, setAllowImages] = useState(session?.remoteImages === 'allow' || trusted.includes(m.from.address) || m.direction === 'out');
  const [html, setHtml] = useState<string | null>(m.html);
  const [showQuoted, setShowQuoted] = useState(false);
  const [details, setDetails] = useState(false);
  const [confirmBlock, setConfirmBlock] = useState(false);
  const [confirmUnsub, setConfirmUnsub] = useState(false);
  // Senders unsubscribed from on this device, so the button keeps saying so after a reload.
  const [unsubscribed, setUnsubscribed] = useState(() => storageGet<string[]>(UNSUB_KEY, []).includes(m.from.address.toLowerCase()));
  const [filtering, setFiltering] = useState(false);
  const isMe = own.has(m.from.address.toLowerCase());

  useEffect(() => {
    if (expanded && m.htmlDeferred && html === null) get<{ html: string | null }>(`/messages/${m.id}/body`).then((b) => setHtml(b.html)).catch(() => undefined);
  }, [expanded, m.htmlDeferred, m.id, html]);

  // A calendar invite shows as a card instead of a file chip.
  const hasInvite = m.direction === 'in' && m.attachments.some((a) => a.stored && isCalendarAttachment(a));
  const files = m.attachments.filter((a) => (!a.inline || !a.contentId || !html?.includes(`cid:${a.contentId}`)) && !(hasInvite && isCalendarAttachment(a)));
  const recipients = [...m.to, ...m.cc].map((a) => (own.has(a.address.toLowerCase()) ? 'me' : displayName(a).split(' ')[0])).join(', ');
  // Sent, Delivered, Opened, Bounced…: what became of a message sent from here.
  const status = m.direction === 'out' ? sentStatus(m.status, (m.tracking?.opened ?? 0) > 0) : null;
  const section = 'group/msg border-b border-border last:border-b-0';
  // What a screen reader says when the keyboard lands on the message.
  const name = [`Message ${index + 1} of ${total}`, isMe ? 'me' : displayName(m.from), listDate(m.sentAt), !m.isRead && 'unread'].filter(Boolean).join(', ');

  if (!expanded) {
    return (
      <button
        type="button"
        data-message-index={index}
        aria-expanded={false}
        aria-label={`${name}, ${m.snippet}`}
        onClick={onToggle}
        className={cn(section, 'flex w-full items-center gap-3 px-4 text-left transition-colors hover:bg-surface-2 md:px-5', phone ? 'h-[60px] active:bg-surface-2' : 'h-[52px] first:rounded-t-xl last:rounded-b-xl')}
      >
        <Avatar name={m.from.name} address={m.from.address} logo={m.fromLogo} size={phone ? 36 : 28} />
        <span className={cn('shrink-0 truncate md:w-[130px]', phone ? 'w-[104px] text-[15px]' : 'w-[110px] text-[13px]', !m.isRead ? 'font-semibold' : 'font-medium')}>{isMe ? 'me' : displayName(m.from)}</span>
        <span className={cn('min-w-0 flex-1 truncate text-faint', phone ? 'text-[14px]' : 'text-[13px]')}>{m.snippet}</span>
        {m.attachments.some((a) => !a.inline) && <PaperclipIcon className="h-[13px] w-[13px] shrink-0 text-faint" />}
        <span className="flex shrink-0 items-center gap-1 text-xs text-faint tabular-nums">
          {status && (
            <Badge size="sm" pill tone={status.tone}>
              {status.label}
            </Badge>
          )}
          {dateTime12(m.sentAt)}
        </span>
      </button>
    );
  }

  const unsubscribe = async () => {
    try {
      const r = await post<{ ok: boolean; method: string; url?: string | null }>(`/messages/${m.id}/unsubscribe`);
      if (r.method === 'link' && r.url) window.open(r.url, '_blank', 'noopener,noreferrer');
      else if (r.ok) {
        setUnsubscribed(true);
        storageSet(UNSUB_KEY, [m.from.address.toLowerCase(), ...storageGet<string[]>(UNSUB_KEY, []).filter((x) => x !== m.from.address.toLowerCase())].slice(0, 200));
        toast.success('Unsubscribe request sent');
      } else toast.error('The sender did not accept the request.');
    } catch (e) {
      toast.error(errorText(e));
    }
  };

  const text = splitQuoted(m.text);
  // Prints in a sandboxed frame: the email's own HTML never runs as part of this page (no scripts), and
  // remote images only load if they're allowed for this message.
  const print = () => {
    const esc = (v: string) => v.replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]!);
    const row = (k: string, v: string) => (v ? `<div><span class="k">${k}</span>${esc(v)}</div>` : '');
    const content = html ?? `<pre style="white-space:pre-wrap;font:inherit;margin:0">${esc(m.text)}</pre>`;
    const doc = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${allowImages ? 'https: data:' : 'data:'}; style-src 'unsafe-inline'; font-src data:"><title>${esc(m.subject || '(no subject)')}</title><style>body{font:14px/1.5 -apple-system,'Segoe UI',Helvetica,Arial,sans-serif;color:#111;margin:24px}.h{border-bottom:1px solid #ccc;padding-bottom:10px;margin-bottom:16px}.h div{margin:2px 0}.k{color:#666;display:inline-block;width:70px}h2{margin:0 0 8px;font-size:18px}</style></head><body><div class="h"><h2>${esc(m.subject || '(no subject)')}</h2>${row('From', formatAddress(m.from))}${row('To', m.to.map(formatAddress).join(', '))}${row('Cc', m.cc.map(formatAddress).join(', '))}${row('Date', dateTime12(m.sentAt))}${row('Mail ID', mailId(m.id))}</div>${content}</body></html>`;
    const frame = document.createElement('iframe');
    frame.setAttribute('sandbox', 'allow-same-origin allow-modals');
    frame.setAttribute('aria-hidden', 'true');
    frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0';
    frame.srcdoc = doc;
    frame.onload = () => {
      try {
        frame.contentWindow?.focus();
        frame.contentWindow?.print();
      } finally {
        setTimeout(() => frame.remove(), 60_000);
      }
    };
    document.body.appendChild(frame);
    post(`/messages/${m.id}/printed`).catch(() => undefined);
  };

  const copyId = () =>
    navigator.clipboard
      .writeText(mailId(m.id))
      .then(() => toast.success(`Copied the mail ID ${mailId(m.id)}`))
      .catch(() => toast.info(`Mail ID: ${mailId(m.id)}`));
  const banner = 'flex flex-wrap items-center gap-2.5 border-b py-2.5 pr-3 pl-4 text-[13px] group-first/msg:rounded-t-xl';

  return (
    <article data-message-index={index} tabIndex={-1} aria-label={name} className={cn(section, 'outline-none focus-visible:shadow-[inset_0_0_0_2px_var(--ring)] first:rounded-t-xl last:rounded-b-xl')}>
      {m.status === 'failed' && (
        <div className={cn(banner, 'border-danger/20 bg-danger-soft text-danger')}>
          <CircleX className="h-[15px] w-[15px]" />
          <span className="flex-1 font-medium">Not sent: {m.error}</span>
          <Button
            size="xs"
            className="border-danger/30 text-fg"
            icon={<RotateCw />}
            onClick={() =>
              post<{ status: string; error?: string }>(`/messages/${m.id}/retry`).then((r) => {
                onChanged();
                if (r.status === 'sent') toast.success('Message sent');
                else toast.error(r.error ?? 'Still failing');
              })
            }
          >
            Retry
          </Button>
        </div>
      )}
      {m.status === 'scheduled' && m.sendAt && (
        <div className={cn(banner, 'border-primary/25 bg-primary-soft text-primary-text')}>
          <CalendarClock className="h-[15px] w-[15px]" />
          <span className="flex-1 font-medium">Scheduled for {fullDate(m.sendAt)}</span>
          <Button
            size="xs"
            onClick={() =>
              post(`/messages/${m.id}/cancel-schedule`).then(() => {
                onChanged();
                toast.success('Moved back to drafts');
              })
            }
          >
            Cancel
          </Button>
        </div>
      )}
      {m.spamReason && (
        <div className={cn(banner, 'border-warning/20 bg-warning-soft text-warning')}>
          <TriangleAlert className="h-[15px] w-[15px]" />
          <span className="font-medium">{m.spamReason}. Be careful with links and attachments.</span>
        </div>
      )}
      <header className="flex items-start gap-3 px-4 pt-4 pb-1.5 md:px-5 md:pt-[18px]">
        <Avatar name={m.from.name} address={m.from.address} logo={m.fromLogo} size={phone ? 40 : 36} />
        <div className="min-w-0 flex-1 cursor-pointer" onClick={onToggle}>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <span className={cn('font-semibold', phone ? 'text-[16px]' : 'text-sm')}>{m.from.name || m.from.address}</span>
            {m.from.name && <span className="truncate text-[12.5px] text-faint max-md:hidden">{m.from.address}</span>}
            <span onClick={(e) => e.stopPropagation()}>
              <AuthBadge m={m} />
            </span>
            {m.listUnsubscribe && canSend && m.direction === 'in' && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  if (!unsubscribed) setConfirmUnsub(true);
                }}
                disabled={unsubscribed}
                className={cn('rounded-full border border-border px-2 font-medium text-muted hover:bg-surface-2 hover:text-fg disabled:opacity-70 disabled:hover:bg-transparent', phone ? 'h-7 text-[13px]' : 'h-[22px] text-[12px]')}
              >
                {unsubscribed ? 'Unsubscribed' : 'Unsubscribe'}
              </button>
            )}
          </div>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setDetails((d) => !d);
            }}
            className={cn('mt-px flex max-w-full items-center gap-[3px] hover:text-fg', phone ? 'text-[14px]' : 'text-[12.5px]', details ? 'text-fg' : 'text-muted')}
          >
            <span className="truncate">to {recipients || 'undisclosed recipients'}</span>
            {details ? <ChevronUp className="h-3 w-3 shrink-0 text-faint" /> : <ChevronDown className="h-3 w-3 shrink-0 text-faint" />}
          </button>
          {phone && (
            <div className="mt-0.5 flex flex-col items-start leading-[18px]">
              <span className="text-[13.5px] text-muted tabular-nums" data-testid="message-time">
                {m.status === 'scheduled' ? 'Not sent yet' : dateTime12(m.sentAt)}
              </span>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  copyId();
                }}
                className="-my-1 py-1 font-mono text-[12px] tracking-tight text-faint active:text-primary-text"
                aria-label={`Copy the mail ID ${mailId(m.id)}`}
                data-testid="mail-id"
              >
                {mailId(m.id)}
              </button>
            </div>
          )}
        </div>
        <div className="flex shrink-0 items-start gap-0.5">
          {/* Computers: the date and a 12-hour time on the right, with the mail ID under it (click to copy).
              Phones show the same under "to me", where there's more room. */}
          {!phone && (
            <span className="mr-1.5 flex flex-col items-end pt-[5px] leading-[16px]">
              <span className="text-[12.5px] text-muted tabular-nums" title={fullDate(m.sentAt)} data-testid="message-time">
                {m.status === 'scheduled' ? 'Not sent yet' : dateTime12(m.sentAt)}
              </span>
              <button type="button" onClick={copyId} title="Click to copy the mail ID" className="font-mono text-[11px] tracking-tight text-faint transition-colors hover:text-primary-text" data-testid="mail-id">
                {mailId(m.id)}
              </button>
            </span>
          )}
          {status && (
            <Badge size="sm" pill tone={status.tone} className="mr-1">
              {status.label}
            </Badge>
          )}
          {canSend && <IconButton label="Reply" shortcut="R" onClick={() => onReply('reply')} icon={<Reply />} className="h-7 w-7 max-md:hidden [&>svg]:h-[15px] [&>svg]:w-[15px]" />}
          <Menu className="w-[230px]" trigger={({ onClick }) => <IconButton label="More" onClick={onClick} icon={<Ellipsis />} className="h-7 w-7 [&>svg]:h-[15px] [&>svg]:w-[15px]" />}>
            {canSend && (
              <>
                <MenuItem icon={<Reply />} onClick={() => onReply('reply')} hint="R">
                  Reply
                </MenuItem>
                <MenuItem icon={<ReplyAll />} onClick={() => onReply('replyAll')} hint="A">
                  Reply all
                </MenuItem>
                <MenuItem icon={<Forward />} onClick={() => onReply('forward')} hint="F">
                  Forward
                </MenuItem>
                <MenuSeparator />
              </>
            )}
            <MenuItem
              icon={<Hash />}
              onClick={copyId}
            >
              Copy mail ID
            </MenuItem>
            {onRemind && (
              <MenuItem icon={<BellPlus />} onClick={onRemind}>
                Remind me about this message
              </MenuItem>
            )}
            {/* The iPhone app's web view can't print. */}
            {!inApp && (
              <MenuItem icon={<Printer />} onClick={print}>
                Print
              </MenuItem>
            )}
            <MenuItem icon={<Download />} onClick={() => window.open(`/api/messages/${m.id}/raw`, '_blank')}>
              Download .eml {m.rawAvailable ? '' : '(rebuilt)'}
            </MenuItem>
            {m.listUnsubscribe && canSend && (
              <MenuItem icon={<MailMinus />} onClick={() => setConfirmUnsub(true)}>
                Unsubscribe
              </MenuItem>
            )}
            {m.direction === 'in' && mailbox && (
              <MenuItem icon={<Funnel />} onClick={() => setFiltering(true)}>
                Filter messages like this
              </MenuItem>
            )}
            {m.direction === 'in' && (
              <>
                <MenuSeparator />
                <MenuItem icon={<Ban />} danger onClick={() => setConfirmBlock(true)}>
                  Block sender
                </MenuItem>
              </>
            )}
          </Menu>
        </div>
      </header>
      {m.activity && <ActivityLine a={m.activity} phone={phone} />}
      {m.tracking && m.status !== 'scheduled' && m.status !== 'failed' && <TrackingLine id={m.id} t={m.tracking} />}
      {details && (
        <dl className="mx-4 mb-[18px] grid max-w-[460px] grid-cols-[84px_1fr] gap-x-2 gap-y-1.5 rounded-lg bg-surface-2 px-3.5 py-3 text-[12.5px] md:mr-5 md:ml-[68px]">
          <dt className="text-faint">From</dt>
          <dd className="break-all">{formatAddress(m.from)}</dd>
          {m.replyTo && (
            <>
              <dt className="text-faint">Reply-to</dt>
              <dd className="break-all">{formatAddress(m.replyTo)}</dd>
            </>
          )}
          <dt className="text-faint">To</dt>
          <dd className="break-all">{m.to.map(formatAddress).join(', ') || '–'}</dd>
          {m.cc.length > 0 && (
            <>
              <dt className="text-faint">Cc</dt>
              <dd className="break-all">{m.cc.map(formatAddress).join(', ')}</dd>
            </>
          )}
          {m.bcc.length > 0 && (
            <>
              <dt className="text-faint">Bcc</dt>
              <dd className="break-all">{m.bcc.map(formatAddress).join(', ')}</dd>
            </>
          )}
          <dt className="text-faint">Date</dt>
          <dd>{fullDate(m.sentAt)}</dd>

          {m.deliveredTo && (
            <>
              <dt className="text-faint">Delivered</dt>
              <dd className="break-all">{m.deliveredTo}</dd>
            </>
          )}
          {m.direction === 'in' && (
            <>
              <dt className="text-faint">Security</dt>
              <dd className={authOk(m) ? 'text-success' : 'text-warning'}>
                SPF {m.auth.spf ?? 'n/a'} · DKIM {m.auth.dkim ?? 'n/a'} · DMARC {m.auth.dmarc ?? 'n/a'}
              </dd>
            </>
          )}
          {m.direction === 'out' && (
            <>
              <dt className="text-faint">Status</dt>
              <dd className="capitalize">{m.status}</dd>
            </>
          )}
        </dl>
      )}
      <div className="px-4 pt-1.5 pb-5 md:pr-7 md:pl-[68px]">
        {hasInvite && <InviteCard messageId={m.id} phone={phone} />}
        {m.truncated && (
          <div className="mb-3 flex items-start gap-2.5 rounded-lg bg-surface-2 px-3 py-2.5 text-[12.5px] text-muted">
            <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            This message was too large to store in full. {m.rawAvailable ? 'Download the .eml from the menu to see all of it.' : ''}
          </div>
        )}
        {html ? (
          <MailFrame
            html={html}
            attachments={m.attachments}
            allowImages={allowImages}
            onAllowImages={() => setAllowImages(true)}
            onTrustSender={() => {
              const list = storageGet<string[]>('oi.trusted', []);
              localStorage.setItem('oi.trusted', JSON.stringify([...new Set([...list, m.from.address])]));
              post('/account/trusted-senders', { pattern: m.from.address }).catch(() => undefined);
              setAllowImages(true);
            }}
          />
        ) : m.htmlDeferred ? (
          <PageSpinner />
        ) : (
          <div className="max-w-[680px]">
            <div className="mail-text text-pretty" dangerouslySetInnerHTML={{ __html: textToSafeHtml(text.main) }} />
            {text.quoted && (
              <>
                <button
                  type="button"
                  onClick={() => setShowQuoted((s) => !s)}
                  className="mt-3 h-4 rounded-full border border-border bg-surface-2 px-2 text-[11px] leading-3 tracking-[1px] text-muted hover:text-fg"
                  aria-label={showQuoted ? 'Hide quoted text' : 'Show quoted text'}
                >
                  •••
                </button>
                {showQuoted && <div className="mail-text mt-2 border-l-2 border-border pl-3 text-muted" dangerouslySetInnerHTML={{ __html: textToSafeHtml(text.quoted) }} />}
              </>
            )}
          </div>
        )}
        {files.length > 0 && (
          <div className="mt-[18px] flex flex-wrap gap-2">
            {files.map((a) => (
              <AttachmentChip key={a.id} a={a} />
            ))}
          </div>
        )}
      </div>
      <ConfirmDialog
        open={confirmBlock}
        onClose={() => setConfirmBlock(false)}
        icon={<Ban />}
        danger
        title={`Block ${m.from.address}?`}
        confirmLabel="Block sender"
        onConfirm={() => {
          setConfirmBlock(false);
          post('/blocked', { pattern: m.from.address, mailboxId })
            .then(() => toast.success(`Blocked ${m.from.address}`))
            .catch((e) => toast.error(errorText(e)));
        }}
      >
        Future mail from them is rejected.
      </ConfirmDialog>
      <ConfirmDialog
        open={confirmUnsub}
        onClose={() => setConfirmUnsub(false)}
        icon={<MailMinus />}
        title={`Unsubscribe from ${m.from.name || m.from.address}?`}
        confirmLabel="Unsubscribe"
        onConfirm={() => {
          setConfirmUnsub(false);
          unsubscribe();
        }}
      >
        {(m.listUnsubscribe?.oneClick && m.listUnsubscribe.url) || m.listUnsubscribe?.mailto
          ? 'OpenInbox asks them to stop sending mail to this address. It can take a few days to take effect.'
          : "This opens the sender's unsubscribe page, where you finish unsubscribing."}
      </ConfirmDialog>
      {filtering && mailbox && (
        <Suspense fallback={null}>
          <FilterDialog
            box={mailbox}
            filter={{ name: m.from.name || m.from.address, conditions: { match: 'all', from: m.from.address }, actions: {}, enabled: true }}
            onClose={() => setFiltering(false)}
            onSaved={() => setFiltering(false)}
          />
        </Suspense>
      )}
    </article>
  );
}

// Shared inboxes: what colleagues did with a message (read, replied, forwarded, printed).
function ActivityLine({ a, phone }: { a: NonNullable<Message['activity']>; phone?: boolean }) {
  const parts: { Icon: typeof Eye; text: string }[] = [];
  if (a.readBy.length) parts.push({ Icon: Eye, text: `Read by ${a.readBy.join(', ')}` });
  if (a.repliedBy.length) parts.push({ Icon: Reply, text: `Replied by ${a.repliedBy.join(', ')}` });
  if (a.forwardedBy.length) parts.push({ Icon: Forward, text: `Forwarded by ${a.forwardedBy.join(', ')}` });
  if (a.printedBy.length) parts.push({ Icon: Printer, text: `Printed by ${a.printedBy.join(', ')}` });
  if (!parts.length) return null;
  return (
    <div className={cn('flex flex-wrap gap-x-3 gap-y-1 px-4 pb-1 text-faint md:pr-5 md:pl-[68px]', phone ? 'text-[13px]' : 'text-[12px]')} data-testid="message-activity">
      {parts.map(({ Icon, text }) => (
        <span key={text} className="inline-flex items-center gap-1">
          <Icon className="h-3 w-3 shrink-0" />
          {text}
        </span>
      ))}
    </div>
  );
}
