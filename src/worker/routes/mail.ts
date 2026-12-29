// Mail API for signed-in users: mailboxes, conversations, messages, attachments, search, labels,
// filters and per-mailbox settings. Access is always checked through mailbox membership.
import { Hono, type Context } from 'hono';
import type { AppBindings } from '../types';
import { body, intParam } from '../lib/validate';
import {
  blockSchema,
  filterSchema,
  labelSchema,
  noteSchema,
  threadActionSchema,
  updateMailboxSchema,
  viewActionSchema,
} from '../../shared/schemas';
import { all, first, placeholders, run } from '../db/db';
import { loadSettings } from '../db/settings';
import { accessibleMailboxes, assertMailbox, assertMessage, assertThread } from '../auth/access';
import { currentUser } from '../auth/middleware';
import { badRequest, forbidden, HttpError, notFound } from '../lib/errors';
import { newId } from '../lib/ids';
import { parseJson } from '../lib/json';
import { FOLDERS, type Folder } from '../../shared/constants';
import {
  applyThreadAction,
  copiesOf,
  countView,
  getThread,
  listThreads,
  messageBody,
  searchThreads,
  unreadCounts,
  unreadDuplicates,
  viewThreadIds,
  type ListParams,
  type ThreadAction,
} from '../services/threads';
import { getMailbox, mailboxSettings, updateMailbox, bumpState } from '../services/mailboxes';
import { forwardDestinations } from '../services/forwarding';
import { attachmentBytes } from '../services/send';
import { contentDisposition, isInlineSafe } from '../mail/decode';
import { storeFor } from '../storage';
import { buildMime } from '../mail/mime';
import { ingest } from '../services/inbound';
import { senderLogoSvg, withSenderLogos } from '../services/sender-logos';
import { eventStatements, logEvents, logOpened, markFor, sharedMailboxes } from '../services/team';
import { sendSystemReply } from '../services/send';
import { answerInvite, calendarLinkToken, readInvite } from '../services/invites';
import { inviteReplySchema } from '../../shared/schemas';
import { trackingEvents } from '../services/tracking';
import { isValidAddress, normalizeAddress, singleLine } from '../mail/address';

export const mail = new Hono<AppBindings>();

mail.get('/mailboxes', async (c) => {
  const user = currentUser(c);
  const access = await accessibleMailboxes(c.env.DB, user);
  if (!access.length) return c.json([]);
  const ids = access.map((a) => a.mailboxId);
  const [boxes, addresses, labels, unread] = await Promise.all([
    all<{ id: number; address: string; display_name: string; kind: string; signature: string; state: number; color: string | null }>(
      c.env.DB,
      `SELECT id, address, display_name, kind, signature, state, color FROM mailboxes WHERE id IN (${placeholders(ids.length)}) ORDER BY address`,
      ...ids,
    ),
    all<{ id: number; address: string; mailbox_id: number; is_primary: number; display_name: string | null }>(
      c.env.DB,
      `SELECT id, address, mailbox_id, is_primary, display_name FROM addresses WHERE mailbox_id IN (${placeholders(ids.length)}) ORDER BY is_primary DESC, address`,
      ...ids,
    ),
    // Shared labels, plus this person's own personal labels (others' personal labels stay hidden).
    all<{ id: number; mailbox_id: number; name: string; color: string; user_id: number | null; kind: string; parent_id: number | null }>(
      c.env.DB,
      `SELECT id, mailbox_id, name, color, user_id, kind, parent_id FROM labels WHERE mailbox_id IN (${placeholders(ids.length)}) AND (user_id IS NULL OR user_id = ?) ORDER BY name`,
      ...ids,
      user.id,
    ),
    unreadCounts(c.env.DB, ids, user.id),
  ]);
  const fields = await all<{ id: number; mailbox_id: number; name: string; kind: string; options: string }>(
    c.env.DB,
    `SELECT id, mailbox_id, name, kind, options FROM custom_fields WHERE mailbox_id IN (${placeholders(ids.length)}) ORDER BY position, id`,
    ...ids,
  );
  return c.json(
    boxes.map((b) => ({
      id: b.id,
      address: b.address,
      displayName: b.display_name,
      kind: b.kind,
      color: b.color,
      canSend: access.find((a) => a.mailboxId === b.id)?.canSend ?? false,
      signature: b.signature,
      state: b.state,
      addresses: addresses.filter((a) => a.mailbox_id === b.id).map((a) => ({ id: a.id, address: a.address, isPrimary: !!a.is_primary, displayName: a.display_name })),
      labels: labels.filter((l) => l.mailbox_id === b.id).map((l) => ({ id: l.id, name: l.name, color: l.color, personal: l.user_id !== null, kind: l.kind === 'folder' ? 'folder' : 'label', parentId: l.parent_id })),
      fields: fields.filter((f) => f.mailbox_id === b.id).map((f) => ({ id: f.id, name: f.name, kind: f.kind, options: parseJson<string[]>(f.options, []) })),
      unread: unread[b.id] ?? {},
    })),
  );
});

// Polling endpoint: one tiny row per mailbox. Clients refetch lists only when a state changes.
mail.get('/sync', async (c) => {
  const user = currentUser(c);
  const rows = await all<{ id: number; state: number }>(
    c.env.DB,
    'SELECT m.id, m.state FROM mailboxes m JOIN mailbox_members mm ON mm.mailbox_id = m.id WHERE mm.user_id = ?',
    user.id,
  );
  return c.json({ states: Object.fromEntries(rows.map((r) => [r.id, r.state])) });
});

async function mailboxScope(c: Context<AppBindings>, param: string | undefined): Promise<number[]> {
  const user = currentUser(c);
  const access = await accessibleMailboxes(c.env.DB, user);
  if (!param || param === 'all') return access.map((a) => a.mailboxId);
  const id = Number(param);
  if (!access.some((a) => a.mailboxId === id)) throw notFound('Mailbox not found.');
  return [id];
}

mail.get('/threads', async (c) => {
  const mailboxIds = await mailboxScope(c, c.req.query('mailbox'));
  const view = (c.req.query('view') ?? 'inbox') as Folder | 'label' | 'scheduled' | 'assigned' | 'reminders';
  if (![...FOLDERS, 'label', 'scheduled', 'assigned', 'reminders'].includes(view)) throw badRequest('Unknown view.');
  const labelId = c.req.query('label') ? Number(c.req.query('label')) : undefined;
  if (view === 'label' && labelId) await visibleLabel(c, labelId);
  const excludeIntercom = c.req.query('intercom') === '0';
  return c.json(await listThreads(c.env.DB, { mailboxIds, view, labelId, userId: currentUser(c).id, cursor: c.req.query('cursor'), excludeIntercom }));
});

// How many conversations a whole view holds, for "Select all 1,240 conversations".
mail.get('/threads/count', async (c) => {
  const mailboxIds = await mailboxScope(c, c.req.query('mailbox'));
  const view = (c.req.query('view') ?? 'inbox') as ListParams['view'];
  if (![...FOLDERS, 'label', 'assigned'].includes(view)) throw badRequest('Unknown view.');
  const labelId = c.req.query('label') ? Number(c.req.query('label')) : undefined;
  if (view === 'label' && labelId) await visibleLabel(c, labelId);
  const excludeIntercom = c.req.query('intercom') === '0';
  return c.json(await countView(c.env.DB, { mailboxIds, view, labelId, userId: currentUser(c).id, excludeIntercom }));
});

mail.get('/threads/:id', async (c) => {
  const user = currentUser(c);
  const t = await assertThread(c.env.DB, user, intParam(c, 'id'));
  const data = await getThread(c.env.DB, t.threadId, user.id);
  if (c.get('settings').senderLogos === 'on') await withSenderLogos(c.env.DB, data.messages);
  const copies = await copiesOf(c.env.DB, t.threadId, (await accessibleMailboxes(c.env.DB, user)).map((a) => a.mailboxId));
  return c.json({ ...data, canSend: t.canSend, copies });
});

// A sender's BIMI logo, from the cache the cron fills. Sandboxed like any SVG from outside.
mail.get('/sender-logos/:domain', async (c) => {
  const svg = c.get('settings').senderLogos === 'on' ? await senderLogoSvg(c.env.DB, c.req.param('domain')) : null;
  if (!svg) throw notFound('No logo.');
  return c.body(svg, 200, {
    'Content-Type': 'image/svg+xml; charset=utf-8',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    'Cache-Control': 'private, max-age=86400',
  });
});

// D1 allows 100 bound parameters per query, so thread ids go to the database in chunks.
export const ACTION_CHUNK = 90;

type ActionInput = { action: ThreadAction | 'move'; labelId?: number; until?: number; userId?: number | null };

// Checks that apply to the whole request, before any conversation changes.
// Also used by the Inbox API (routes/api.ts), so keys follow the same rules as the web app.
export async function checkThreadAction(c: Context<AppBindings>, input: ActionInput): Promise<{ folder: { mailbox_id: number; kind: string; name: string; user_id: number | null } | null }> {
  if ((input.action === 'label' || input.action === 'unlabel' || input.action === 'move') && input.labelId) await visibleLabel(c, input.labelId);
  if (input.action !== 'move') return { folder: null };
  if (!input.labelId) throw badRequest('Missing folder.');
  const folder = await first<{ mailbox_id: number; kind: string; name: string; user_id: number | null }>(c.env.DB, 'SELECT mailbox_id, kind, name, user_id FROM labels WHERE id = ?', input.labelId);
  if (!folder || folder.kind !== 'folder') throw badRequest('That is not a folder.');
  return { folder };
}

// One action on up to ACTION_CHUNK conversations the person can open. Returns how many changed.
export async function runThreadAction(c: Context<AppBindings>, threads: { id: number; mailboxId: number }[], input: ActionInput, folder: { mailbox_id: number; name: string; user_id: number | null } | null): Promise<number> {
  if (!threads.length) return 0;
  const user = currentUser(c);
  const settings = await loadSettings(c.env.DB);
  if (input.action === 'move') {
    if (!folder) return 0;
    // Into a custom folder: out of the Inbox (archived) and out of any other folder this person sees.
    const inBox = threads.filter((t) => t.mailboxId === folder.mailbox_id);
    if (!inBox.length) return 0;
    await applyThreadAction(c.env, settings, inBox, 'archive', {});
    const ids = inBox.map((t) => t.id);
    await c.env.DB.batch([
      c.env.DB
        .prepare(`DELETE FROM thread_labels WHERE thread_id IN (${placeholders(ids.length)}) AND label_id IN (SELECT id FROM labels WHERE kind = 'folder' AND (user_id IS NULL OR user_id = ?))`)
        .bind(...ids, user.id),
      ...ids.map((t) => c.env.DB.prepare('INSERT OR IGNORE INTO thread_labels (thread_id, label_id) VALUES (?, ?)').bind(t, input.labelId)),
      bumpState(c.env.DB, folder.mailbox_id),
      ...(folder.user_id ? [] : eventStatements(c.env.DB, ids.map((t) => ({ threadId: t, userId: user.id, action: 'move', details: folder.name })))),
    ]);
    return inBox.length;
  }
  if (input.action === 'assign' && input.userId) {
    const boxes = [...new Set(threads.map((t) => t.mailboxId))];
    const member = await all<{ mailbox_id: number }>(
      c.env.DB,
      `SELECT mailbox_id FROM mailbox_members WHERE user_id = ? AND mailbox_id IN (${placeholders(boxes.length)})`,
      input.userId,
      ...boxes,
    );
    if (member.length !== boxes.length) throw badRequest('That person is not a member of this mailbox.');
  }
  // Deleted conversations take their history with them, so log before, and only what still exists after.
  const label = input.labelId ? await first<{ name: string; user_id: number | null }>(c.env.DB, 'SELECT name, user_id FROM labels WHERE id = ?', input.labelId) : null;
  const assignee = input.action === 'assign' && input.userId ? await first<{ name: string }>(c.env.DB, 'SELECT name FROM users WHERE id = ?', input.userId) : null;
  await applyThreadAction(c.env, settings, threads, input.action, { labelId: input.labelId, until: input.until, userId: input.userId });
  const ids = threads.map((t) => t.id);
  // Read state per person on shared inboxes, and the conversation's history.
  const shared = await sharedMailboxes(c.env.DB, threads.map((t) => t.mailboxId));
  const sharedThreads = threads.filter((t) => shared.has(t.mailboxId)).map((t) => t.id);
  if ((input.action === 'read' || input.action === 'unread') && sharedThreads.length) await c.env.DB.batch(markFor(c.env.DB, sharedThreads, user.id, input.action === 'read'));
  // Back to the Inbox: out of the custom folders this person sees.
  if (input.action === 'inbox')
    await run(
      c.env.DB,
      `DELETE FROM thread_labels WHERE thread_id IN (${placeholders(ids.length)}) AND label_id IN (SELECT id FROM labels WHERE kind = 'folder' AND (user_id IS NULL OR user_id = ?))`,
      ...ids,
      user.id,
    );
  if (input.action === 'read') await logOpened(c.env.DB, ids, user.id);
  else if (input.action !== 'delete' && !label?.user_id) {
    const details =
      input.action === 'label' || input.action === 'unlabel'
        ? (label?.name ?? '')
        : input.action === 'snooze' && input.until
          ? new Date(input.until).toISOString()
          : input.action === 'assign'
            ? (assignee?.name ?? '')
            : '';
    await logEvents(c.env.DB, ids.map((id) => ({ threadId: id, userId: user.id, action: input.action === 'assign' && !input.userId ? 'unassign' : input.action, details })));
  }
  return threads.length;
}

mail.post('/threads/actions', async (c) => {
  const user = currentUser(c);
  const input = await body(c, threadActionSchema);
  const { folder } = await checkThreadAction(c, input);
  let count = 0;
  for (let i = 0; i < input.threadIds.length; i += ACTION_CHUNK) {
    const ids = input.threadIds.slice(i, i + ACTION_CHUNK);
    const rows = await all<{ id: number; mailbox_id: number }>(
      c.env.DB,
      `SELECT t.id, t.mailbox_id FROM threads t JOIN mailbox_members mm ON mm.mailbox_id = t.mailbox_id AND mm.user_id = ? WHERE t.id IN (${placeholders(ids.length)})`,
      user.id,
      ...ids,
    );
    count += await runThreadAction(c, rows.map((r) => ({ id: r.id, mailboxId: r.mailbox_id })), input, folder);
  }
  return c.json({ ok: true, count });
});

// An action on every conversation in a view, one batch per request: the web app calls again with
// the returned cursor until it is null. Walking the view by its sort order means threads the action
// moves out of the view, and mail arriving meanwhile, never shift the remaining pages.
mail.post('/threads/actions/view', async (c) => {
  const input = await body(c, viewActionSchema);
  const mailboxIds = await mailboxScope(c, String(input.mailbox));
  if (input.view === 'label' && input.label) await visibleLabel(c, input.label);
  const { folder } = await checkThreadAction(c, input);
  const { threads, nextCursor } = await viewThreadIds(c.env.DB, {
    mailboxIds,
    view: input.view,
    labelId: input.label,
    userId: currentUser(c).id,
    cursor: input.cursor,
    limit: ACTION_CHUNK,
    excludeIntercom: input.excludeIntercom,
  });
  const count = await runThreadAction(c, threads, input, folder);
  return c.json({ count, nextCursor });
});

mail.post('/threads/:id/notes', async (c) => {
  const user = currentUser(c);
  const t = await assertThread(c.env.DB, user, intParam(c, 'id'));
  const { body: text } = await body(c, noteSchema);
  const id = newId();
  await c.env.DB.batch([
    c.env.DB.prepare('INSERT INTO thread_notes (id, thread_id, user_id, body, created_at) VALUES (?, ?, ?, ?, ?)').bind(id, t.threadId, user.id, text, Date.now()),
    bumpState(c.env.DB, t.mailboxId),
    ...eventStatements(c.env.DB, [{ threadId: t.threadId, userId: user.id, action: 'note' }]),
  ]);
  return c.json({ id });
});

mail.delete('/notes/:id', async (c) => {
  const user = currentUser(c);
  const note = await first<{ thread_id: number; user_id: number }>(c.env.DB, 'SELECT thread_id, user_id FROM thread_notes WHERE id = ?', intParam(c, 'id'));
  if (!note) throw notFound();
  const t = await assertThread(c.env.DB, user, note.thread_id);
  if (note.user_id !== user.id && user.role === 'member') throw forbidden('You can only delete your own notes.');
  await c.env.DB.batch([c.env.DB.prepare('DELETE FROM thread_notes WHERE id = ?').bind(intParam(c, 'id')), bumpState(c.env.DB, t.mailboxId)]);
  return c.json({ ok: true });
});

mail.get('/messages/:id/body', async (c) => {
  const m = await assertMessage(c.env.DB, currentUser(c), intParam(c, 'id'));
  return c.json(await messageBody(c.env.DB, m.messageId));
});

// Opens and clicks of a sent message.
mail.get('/messages/:id/tracking', async (c) => {
  const m = await assertMessage(c.env.DB, currentUser(c), intParam(c, 'id'));
  return c.json(await trackingEvents(c.env.DB, m.messageId));
});

// The original .eml when it was kept; otherwise rebuilt from the stored parts.
mail.get('/messages/:id/raw', async (c) => {
  const m = await assertMessage(c.env.DB, currentUser(c), intParam(c, 'id'));
  const row = await first<{ raw_key: string | null; raw_store: 'd1' | 'r2' | null; subject: string; from_addr: string; from_name: string; to_addrs: string; cc_addrs: string; message_id: string | null; in_reply_to: string | null; refs: string | null; sent_at: number }>(
    c.env.DB,
    'SELECT raw_key, raw_store, subject, from_addr, from_name, to_addrs, cc_addrs, message_id, in_reply_to, refs, sent_at FROM messages WHERE id = ?',
    m.messageId,
  );
  if (!row) throw notFound();
  const name = `${(row.subject || 'message').replace(/[^\w .-]+/g, '').trim().slice(0, 60) || 'message'}.eml`;
  if (row.raw_key && row.raw_store) {
    const store = await storeFor(c.env, await loadSettings(c.env.DB), row.raw_store);
    const bytes = await store?.get(row.raw_key);
    if (bytes) {
      return new Response(bytes, { headers: { 'Content-Type': 'message/rfc822', 'Content-Disposition': contentDisposition('attachment', name), 'Cache-Control': 'private, no-store' } });
    }
  }
  const b = await messageBody(c.env.DB, m.messageId);
  const raw = buildMime({
    from: { name: row.from_name, address: row.from_addr },
    to: parseJson(row.to_addrs, []),
    cc: parseJson(row.cc_addrs, []),
    subject: row.subject,
    text: b.text,
    html: b.html,
    messageId: row.message_id ?? `${m.messageId}@openinbox.invalid`,
    inReplyTo: row.in_reply_to,
    references: (row.refs ?? '').split(' ').filter(Boolean),
    date: new Date(row.sent_at),
    headers: { 'X-OpenInbox-Reconstructed': 'yes (the original was too large to keep in text-only mode)' },
  });
  return new Response(raw, { headers: { 'Content-Type': 'message/rfc822', 'Content-Disposition': contentDisposition('attachment', name), 'Cache-Control': 'private, no-store' } });
});

mail.get('/attachments/:id', async (c) => {
  const user = currentUser(c);
  const a = await first<{ id: number; message_id: number; filename: string; content_type: string; stored: number }>(
    c.env.DB,
    'SELECT id, message_id, filename, content_type, stored FROM attachments WHERE id = ?',
    intParam(c, 'id'),
  );
  if (!a) throw notFound('Attachment not found.');
  await assertMessage(c.env.DB, user, a.message_id);
  if (!a.stored) throw new HttpError(404, 'not_stored', 'This attachment was not stored. Enable attachments (R2) to keep them for new mail.');
  const bytes = await attachmentBytes(c.env, await loadSettings(c.env.DB), a.id);
  if (!bytes) throw notFound('The attachment data is no longer available.');
  const inline = c.req.query('inline') === '1' && isInlineSafe(a.content_type);
  return new Response(bytes, {
    headers: {
      'Content-Type': inline ? a.content_type : 'application/octet-stream',
      'Content-Disposition': contentDisposition(inline ? 'inline' : 'attachment', a.filename || 'attachment'),
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox",
      'Cache-Control': 'private, max-age=3600',
    },
  });
});

// Calendar invites: the parsed invite, answering it, and a short-lived "Add to calendar" link.
mail.get('/messages/:id/invite', async (c) => {
  const user = currentUser(c);
  const access = await assertMessage(c.env.DB, user, intParam(c, 'id'));
  const invite = await readInvite(c.env, await loadSettings(c.env.DB), user, access);
  if (!invite) throw notFound('This message has no calendar invite.');
  return c.json(invite);
});

mail.post('/messages/:id/invite/reply', async (c) => {
  const user = currentUser(c);
  const access = await assertMessage(c.env.DB, user, intParam(c, 'id'));
  if (!access.canSend) throw forbidden('You can read this mailbox but not send from it.');
  const { response } = await body(c, inviteReplySchema);
  return c.json(await answerInvite(c.env, await loadSettings(c.env.DB), user, access, response));
});

mail.post('/messages/:id/invite/link', async (c) => {
  const user = currentUser(c);
  const access = await assertMessage(c.env.DB, user, intParam(c, 'id'));
  const invite = await readInvite(c.env, await loadSettings(c.env.DB), user, access);
  if (!invite) throw notFound('This message has no calendar invite.');
  return c.json({ url: `/api/calendar/${await calendarLinkToken(c.env, invite.attachmentId)}.ics` });
});

mail.post('/messages/:id/unsubscribe', async (c) => {
  const user = currentUser(c);
  const m = await assertMessage(c.env.DB, user, intParam(c, 'id'));
  const row = await first<{ list_unsubscribe: string | null; thread_id: number; delivered_to: string | null; message_id: string | null; refs: string | null }>(
    c.env.DB,
    'SELECT list_unsubscribe, thread_id, delivered_to, message_id, refs FROM messages WHERE id = ?',
    m.messageId,
  );
  const lu = parseJson<{ url?: string; mailto?: string; oneClick: boolean } | null>(row?.list_unsubscribe, null);
  if (!lu) throw badRequest('This message has no unsubscribe option.');
  if (lu.oneClick && lu.url) {
    const res = await fetch(lu.url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'List-Unsubscribe=One-Click', redirect: 'follow' });
    return c.json({ ok: res.ok, method: 'one-click' });
  }
  if (lu.mailto && m.canSend) {
    // The mailto comes from the sender: its address must be a plain address (a decoded CR/LF
    // would inject SMTP commands), and its subject and body stay short.
    const url = new URL(lu.mailto);
    let to = '';
    try {
      to = normalizeAddress(decodeURIComponent(url.pathname));
    } catch {
      // malformed percent-escape
    }
    if (!isValidAddress(to)) throw badRequest('This message has an invalid unsubscribe address.');
    const box = await getMailbox(c.env.DB, m.mailboxId);
    await sendSystemReply(c.env, await loadSettings(c.env.DB), {
      mailboxId: m.mailboxId,
      threadId: row!.thread_id,
      from: { name: box.display_name, address: box.address },
      to: { name: '', address: to },
      subject: singleLine(url.searchParams.get('subject') ?? '').trim().slice(0, 200) || 'unsubscribe',
      text: (url.searchParams.get('body') ?? '').slice(0, 500) || 'unsubscribe',
      inReplyTo: null,
      references: [],
    });
    return c.json({ ok: true, method: 'mailto' });
  }
  return c.json({ ok: false, method: 'link', url: lu.url ?? null });
});

// How many unread Inbox conversations are copies of the same email in another of this person's inboxes,
// so the Unified inbox count can show each email once.
mail.get('/unread-duplicates', async (c) => {
  const user = currentUser(c);
  const ids = (await accessibleMailboxes(c.env.DB, user)).map((a) => a.mailboxId);
  return c.json({ inbox: await unreadDuplicates(c.env.DB, ids, user.id) });
});

mail.get('/search', async (c) => {
  const q = (c.req.query('q') ?? '').slice(0, 500);
  if (!q.trim()) return c.json({ threads: [] });
  const mailboxIds = await mailboxScope(c, c.req.query('mailbox'));
  return c.json({ threads: await searchThreads(c.env.DB, mailboxIds, q, 50, currentUser(c).id) });
});

// Intercom directory: the active users of this server whose login email is one of its addresses
// (with their nicknames) and every inbox address, so the composer can suggest them by name,
// nickname or address. Visible to every signed-in user, like a company address book.
mail.get('/intercom/directory', async (c) => {
  currentUser(c);
  const [people, boxes] = await Promise.all([
    all<{ name: string; nickname: string | null; email: string }>(
      c.env.DB,
      "SELECT u.name, u.nickname, u.email FROM users u JOIN addresses a ON a.address = u.email WHERE u.status = 'active' ORDER BY u.name",
    ),
    // Every inbox (personal or shared, e.g. support@) has its own Intercom folder, so it can be written to.
    all<{ address: string; display_name: string }>(c.env.DB, 'SELECT address, display_name FROM mailboxes ORDER BY address'),
  ]);
  const out = people.map((r) => ({ name: r.name, nickname: r.nickname, address: r.email }));
  for (const b of boxes) if (!out.some((o) => o.address === b.address)) out.push({ name: b.display_name, nickname: null, address: b.address });
  return c.json(out);
});

mail.get('/contacts', async (c) => {
  const user = currentUser(c);
  const ids = (await accessibleMailboxes(c.env.DB, user)).map((a) => a.mailboxId);
  const q = (c.req.query('q') ?? '').trim().toLowerCase().slice(0, 100);
  if (!ids.length || !q) return c.json([]);
  const like = `%${q.replace(/[%_]/g, '')}%`;
  const rows = await all<{ address: string; name: string }>(
    c.env.DB,
    `SELECT address, MAX(name) AS name FROM contacts WHERE mailbox_id IN (${placeholders(ids.length)}) AND (address LIKE ? OR name LIKE ?)
      GROUP BY address ORDER BY MAX(use_count) DESC, MAX(last_used_at) DESC LIMIT 8`,
    ...ids,
    like,
    like,
  );
  return c.json(rows);
});

// Labels -------------------------------------------------------------------------------------------

mail.post('/mailboxes/:id/labels', async (c) => {
  const mailboxId = intParam(c, 'id');
  await assertMailbox(c.env.DB, currentUser(c), mailboxId);
  const input = await body(c, labelSchema);
  const id = newId();
  try {
    await c.env.DB.batch([
      c.env.DB
        .prepare('INSERT INTO labels (id, mailbox_id, name, color, created_at, user_id, kind, parent_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .bind(id, mailboxId, input.name, input.color, Date.now(), input.personal ? currentUser(c).id : null, input.kind ?? 'label', await validParent(c, mailboxId, input.kind ?? 'label', input.parentId ?? null, null)),
      bumpState(c.env.DB, mailboxId),
    ]);
  } catch {
    throw badRequest(`A label named "${input.name}" already exists.`);
  }
  return c.json({ id });
});

// Folders inside folders: the parent must be a folder of the same inbox this person can see, and not the
// folder itself or one inside it.
async function validParent(c: Context<AppBindings>, mailboxId: number, kind: string, parentId: number | null, selfId: number | null): Promise<number | null> {
  if (!parentId) return null;
  if (kind !== 'folder') throw badRequest('Only folders can be inside other folders.');
  const p = await visibleLabel(c, parentId);
  const row = await first<{ kind: string }>(c.env.DB, 'SELECT kind FROM labels WHERE id = ?', parentId);
  if (p.mailbox_id !== mailboxId || row?.kind !== 'folder') throw badRequest('Pick a folder of the same inbox.');
  for (let at: number | null = parentId, hops = 0; at && hops < 20; hops++) {
    if (at === selfId) throw badRequest("A folder can't be inside itself.");
    at = (await first<{ parent_id: number | null }>(c.env.DB, 'SELECT parent_id FROM labels WHERE id = ?', at))?.parent_id ?? null;
  }
  return parentId;
}

// A label this person may see and use: shared with one of their inboxes, or their own personal one.
async function visibleLabel(c: Context<AppBindings>, id: number): Promise<{ mailbox_id: number; user_id: number | null }> {
  const label = await first<{ mailbox_id: number; user_id: number | null }>(c.env.DB, 'SELECT mailbox_id, user_id FROM labels WHERE id = ?', id);
  if (!label || (label.user_id !== null && label.user_id !== currentUser(c).id)) throw notFound('Label not found.');
  return label;
}

async function labelOwner(c: Context<AppBindings>, id: number): Promise<number> {
  const label = await visibleLabel(c, id);
  await assertMailbox(c.env.DB, currentUser(c), label.mailbox_id);
  return label.mailbox_id;
}

mail.patch('/labels/:id', async (c) => {
  const id = intParam(c, 'id');
  const mailboxId = await labelOwner(c, id);
  const input = await body(c, labelSchema);
  const current = await first<{ kind: string; parent_id: number | null }>(c.env.DB, 'SELECT kind, parent_id FROM labels WHERE id = ?', id);
  const parent = input.parentId === undefined ? (current?.parent_id ?? null) : await validParent(c, mailboxId, current?.kind ?? 'label', input.parentId, id);
  await c.env.DB.batch([c.env.DB.prepare('UPDATE labels SET name = ?, color = ?, parent_id = ? WHERE id = ?').bind(input.name, input.color, parent, id), bumpState(c.env.DB, mailboxId)]).catch(() => {
    throw badRequest(`A label named "${input.name}" already exists.`);
  });
  return c.json({ ok: true });
});

mail.delete('/labels/:id', async (c) => {
  const id = intParam(c, 'id');
  const mailboxId = await labelOwner(c, id);
  await c.env.DB.batch([c.env.DB.prepare('DELETE FROM labels WHERE id = ?').bind(id), bumpState(c.env.DB, mailboxId)]);
  return c.json({ ok: true });
});

// Filters ------------------------------------------------------------------------------------------

mail.get('/mailboxes/:id/filters', async (c) => {
  const mailboxId = intParam(c, 'id');
  await assertMailbox(c.env.DB, currentUser(c), mailboxId);
  const rows = await all<{ id: number; name: string; conditions: string; actions: string; position: number; enabled: number }>(
    c.env.DB,
    'SELECT id, name, conditions, actions, position, enabled FROM filters WHERE mailbox_id = ? ORDER BY position, id',
    mailboxId,
  );
  return c.json(rows.map((r) => ({ id: r.id, name: r.name, conditions: parseJson(r.conditions, {}), actions: parseJson(r.actions, {}), position: r.position, enabled: !!r.enabled })));
});

mail.post('/mailboxes/:id/filters', async (c) => {
  const mailboxId = intParam(c, 'id');
  await assertMailbox(c.env.DB, currentUser(c), mailboxId);
  const f = await body(c, filterSchema);
  const id = newId();
  const max = await first<{ p: number | null }>(c.env.DB, 'SELECT MAX(position) AS p FROM filters WHERE mailbox_id = ?', mailboxId);
  await run(
    c.env.DB,
    'INSERT INTO filters (id, mailbox_id, name, conditions, actions, position, enabled, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    id,
    mailboxId,
    f.name,
    JSON.stringify(f.conditions),
    JSON.stringify(f.actions),
    (max?.p ?? 0) + 1,
    f.enabled ? 1 : 0,
    Date.now(),
  );
  return c.json({ id });
});

async function filterOwner(c: Context<AppBindings>, id: number): Promise<number> {
  const f = await first<{ mailbox_id: number }>(c.env.DB, 'SELECT mailbox_id FROM filters WHERE id = ?', id);
  if (!f) throw notFound('Filter not found.');
  await assertMailbox(c.env.DB, currentUser(c), f.mailbox_id);
  return f.mailbox_id;
}

mail.put('/filters/:id', async (c) => {
  const id = intParam(c, 'id');
  await filterOwner(c, id);
  const f = await body(c, filterSchema);
  await run(c.env.DB, 'UPDATE filters SET name = ?, conditions = ?, actions = ?, enabled = ? WHERE id = ?', f.name, JSON.stringify(f.conditions), JSON.stringify(f.actions), f.enabled ? 1 : 0, id);
  return c.json({ ok: true });
});

mail.delete('/filters/:id', async (c) => {
  const id = intParam(c, 'id');
  await filterOwner(c, id);
  await run(c.env.DB, 'DELETE FROM filters WHERE id = ?', id);
  return c.json({ ok: true });
});

// Members of a mailbox, for assigning conversations in shared inboxes.
mail.get('/mailboxes/:id/members', async (c) => {
  const mailboxId = intParam(c, 'id');
  await assertMailbox(c.env.DB, currentUser(c), mailboxId);
  const members = await all<{ user_id: number; name: string; email: string }>(
    c.env.DB,
    "SELECT mm.user_id, u.name, u.email FROM mailbox_members mm JOIN users u ON u.id = mm.user_id WHERE mm.mailbox_id = ? AND u.status = 'active' ORDER BY u.name",
    mailboxId,
  );
  return c.json({ members: members.map((m) => ({ userId: m.user_id, name: m.name, email: m.email })) });
});

// Per-mailbox settings members can change: signature, auto-reply, forwarding -------------------

mail.get('/mailboxes/:id/settings', async (c) => {
  const mailboxId = intParam(c, 'id');
  await assertMailbox(c.env.DB, currentUser(c), mailboxId);
  const m = await getMailbox(c.env.DB, mailboxId);
  // The owner of a new address verifies it in their own mail, then comes back here.
  const destinations = await forwardDestinations(c.env, await loadSettings(c.env.DB), 'pending');
  return c.json({ ...mailboxSettings(m), displayName: m.display_name, destinations });
});

mail.patch('/mailboxes/:id/settings', async (c) => {
  const user = currentUser(c);
  const mailboxId = intParam(c, 'id');
  await assertMailbox(c.env.DB, user, mailboxId, true);
  const input = await body(c, updateMailboxSchema.omit({ kind: true }));
  if (input.forwardTo?.length) {
    const known = await all<{ address: string }>(
      c.env.DB,
      `SELECT address FROM forward_destinations WHERE address IN (${placeholders(input.forwardTo.length)})`,
      ...input.forwardTo.map((a) => a.toLowerCase()),
    );
    if (known.length !== input.forwardTo.length) throw badRequest('Forwarding addresses must be added and verified by an admin first (Admin > Settings > Forwarding).');
  }
  await updateMailbox(c.env.DB, mailboxId, { ...input, forwardTo: input.forwardTo?.map((a) => a.toLowerCase()) });
  await run(c.env.DB, 'UPDATE mailboxes SET state = state + 1 WHERE id = ?', mailboxId);
  return c.json({ ok: true });
});

mail.post('/blocked', async (c) => {
  const user = currentUser(c);
  const input = await body(c, blockSchema);
  if (input.mailboxId) await assertMailbox(c.env.DB, user, input.mailboxId);
  else if (user.role === 'member') throw forbidden('Only admins can block senders for every mailbox.');
  const pattern = input.pattern.toLowerCase();
  if (!/^[^\s@]*@[^\s@]+\.[^\s@]+$/.test(pattern)) throw badRequest('Enter an address or @domain.');
  await run(c.env.DB, 'INSERT INTO blocked_senders (id, mailbox_id, pattern, created_at) VALUES (?, ?, ?, ?)', newId(), input.mailboxId ?? null, pattern, Date.now());
  return c.json({ ok: true });
});

function sanitizeImportLabels(repeated: string[], csv: string | undefined): string[] {
  const raw = repeated.length ? repeated : csv ? csv.split(',') : [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    // eslint-disable-next-line no-control-regex
    const name = item.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60).trim();
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(name);
    if (out.length >= 10) break;
  }
  return out;
}

// Import: one .eml per request (the web app sends files one by one).
mail.post('/mailboxes/:id/import', async (c) => {
  const user = currentUser(c);
  const mailboxId = intParam(c, 'id');
  await assertMailbox(c.env.DB, user, mailboxId);
  const bytes = new Uint8Array(await c.req.arrayBuffer());
  if (!bytes.byteLength) throw badRequest('Empty file.');
  if (bytes.byteLength > 25 * 1024 * 1024) throw badRequest('Files over 25 MB cannot be imported.');
  const box = await getMailbox(c.env.DB, mailboxId);
  const settings = await loadSettings(c.env.DB);

  const folderParam = c.req.query('folder');
  const folderOverride =
    folderParam === 'inbox' || folderParam === 'archive' || folderParam === 'trash' || folderParam === 'spam'
      ? folderParam
      : 'archive';

  const r = await ingest({ env: c.env, settings }, bytes, {
    rcpt: box.address,
    envelopeFrom: '',
    recipient: { mailboxId, address: box.address, via: 'exact' },
    folderOverride,
    markRead: true,
  });

  if (r.threadId) {
    const labelNames = sanitizeImportLabels(c.req.queries('label') ?? [], c.req.query('labels'));
    const starred = c.req.query('starred') === '1';
    const stmts: D1PreparedStatement[] = [];
    const now = Date.now();

    if (labelNames.length > 0) {
      const existing = await all<{ id: number; name: string }>(c.env.DB, 'SELECT id, name FROM labels WHERE mailbox_id = ?', mailboxId);
      const byLower = new Map(existing.map((l) => [l.name.toLowerCase(), l.id]));

      for (const name of labelNames) {
        const existingId = byLower.get(name.toLowerCase());
        if (existingId) {
          stmts.push(c.env.DB.prepare('INSERT OR IGNORE INTO thread_labels (thread_id, label_id) VALUES (?, ?)').bind(r.threadId, existingId));
        } else {
          stmts.push(
            c.env.DB.prepare('INSERT OR IGNORE INTO labels (id, mailbox_id, name, color, created_at) VALUES (?, ?, ?, ?, ?)').bind(newId(), mailboxId, name, 'slate', now),
            c.env.DB
              .prepare('INSERT OR IGNORE INTO thread_labels (thread_id, label_id) SELECT ?, id FROM labels WHERE mailbox_id = ? AND name = ? COLLATE NOCASE LIMIT 1')
              .bind(r.threadId, mailboxId, name),
          );
        }
      }
    }

    if (starred) {
      stmts.push(c.env.DB.prepare('UPDATE threads SET starred = 1, updated_at = ? WHERE id = ? AND mailbox_id = ?').bind(now, r.threadId, mailboxId));
    }

    if (stmts.length > 0) {
      stmts.push(bumpState(c.env.DB, mailboxId));
      await c.env.DB.batch(stmts);
    }
  }

  return c.json(r);
});

// Export: message ids for the web app to download one by one and zip in the browser.
mail.get('/mailboxes/:id/export', async (c) => {
  const mailboxId = intParam(c, 'id');
  await assertMailbox(c.env.DB, currentUser(c), mailboxId);
  const after = Number(c.req.query('after') ?? 0);
  const rows = await all<{ id: number; subject: string; sent_at: number }>(
    c.env.DB,
    "SELECT id, subject, sent_at FROM messages WHERE mailbox_id = ? AND status NOT IN ('draft') AND id > ? ORDER BY id LIMIT 500",
    mailboxId,
    after,
  );
  return c.json({ messages: rows, next: rows.length === 500 ? rows[rows.length - 1].id : null });
});
