// Calendar invites: read the invite in a message, answer it (an iTIP REPLY to the organizer, sent like
// any other mail), and give out short-lived links to the .ics so phones can add it to a calendar.
import type { Env } from '../env';
import type { AppSettings } from '../db/settings';
import { all, first, run } from '../db/db';
import { badRequest, HttpError, notFound } from '../lib/errors';
import { fromBase64Url, hmacSha256, safeEqual, toBase64Url } from '../lib/crypto';
import { storeFor } from '../storage';
import { buildReply, isCalendarAttachment, parseIcs, PARTSTAT_WORD, type IcsEvent, type PartStat } from '../../shared/ics';
import { attachmentBytes, saveDraft, sendDraft } from './send';
import type { SessionUser } from '../types';

export interface InviteView {
  attachmentId: number;
  method: string;
  event: IcsEvent;
  me: string | null; // the attendee address that is one of this mailbox's addresses
  myResponse: PartStat | null;
  canReply: boolean;
}

async function calendarAttachment(env: Env, settings: AppSettings, messageId: number): Promise<{ id: number; text: string } | null> {
  const rows = await all<{ id: number; filename: string | null; content_type: string; stored: number }>(
    env.DB,
    'SELECT id, filename, content_type, stored FROM attachments WHERE message_id = ? ORDER BY id',
    messageId,
  );
  const a = rows.find((r) => r.stored && isCalendarAttachment({ contentType: r.content_type, filename: r.filename }));
  if (!a) return null;
  const bytes = await attachmentBytes(env, settings, a.id);
  if (!bytes || bytes.byteLength > 512_000) return null;
  return { id: a.id, text: new TextDecoder().decode(bytes) };
}

export async function readInvite(env: Env, settings: AppSettings, user: SessionUser, access: { messageId: number; mailboxId: number; canSend: boolean }): Promise<InviteView | null> {
  const att = await calendarAttachment(env, settings, access.messageId);
  if (!att) return null;
  const cal = parseIcs(att.text);
  if (!cal.event) return null;
  const own = new Set((await all<{ address: string }>(env.DB, 'SELECT address FROM addresses WHERE mailbox_id = ?', access.mailboxId)).map((r) => r.address.toLowerCase()));
  const me = cal.event.attendees.find((p) => own.has(p.email))?.email ?? null;
  const saved = await first<{ response: PartStat }>(env.DB, 'SELECT response FROM invite_responses WHERE message_id = ? AND user_id = ?', access.messageId, user.id);
  const cancelled = cal.method === 'CANCEL' || cal.event.status === 'CANCELLED';
  return {
    attachmentId: att.id,
    method: cal.method,
    event: cal.event,
    me,
    myResponse: saved?.response ?? null,
    canReply: access.canSend && !cancelled && cal.method !== 'REPLY' && !!cal.event.organizer?.email && !!cal.event.uid,
  };
}

export async function answerInvite(env: Env, settings: AppSettings, user: SessionUser, access: { messageId: number; mailboxId: number; canSend: boolean }, response: PartStat): Promise<{ status: string; error?: string }> {
  const invite = await readInvite(env, settings, user, access);
  if (!invite) throw notFound('This message has no calendar invite.');
  if (!invite.canReply) throw new HttpError(409, 'cannot_reply', 'This invite can’t be answered from here.');
  const ev = invite.event;
  // Answer as the invited address if it's ours, else the address the message came in on.
  const msg = await first<{ delivered_to: string | null; subject: string }>(env.DB, 'SELECT delivered_to, subject FROM messages WHERE id = ?', access.messageId);
  const box = await first<{ address: string; display_name: string }>(env.DB, 'SELECT address, display_name FROM mailboxes WHERE id = ?', access.mailboxId);
  const ownAddresses = (await all<{ address: string }>(env.DB, 'SELECT address FROM addresses WHERE mailbox_id = ?', access.mailboxId)).map((r) => r.address.toLowerCase());
  const delivered = msg?.delivered_to?.toLowerCase();
  const from = invite.me ?? (delivered && ownAddresses.includes(delivered) ? delivered : (box?.address ?? ''));
  const name = user.name || box?.display_name || '';
  const ics = buildReply(ev, { email: from, name }, response);
  const bytes = new TextEncoder().encode(ics);

  // A one-off "upload" kept in D1, so this works without R2 too.
  const blobKey = `ics/${crypto.randomUUID()}`;
  await (await storeFor(env, settings, 'd1'))!.put(blobKey, bytes);
  const uploadId = crypto.randomUUID();
  await run(
    env.DB,
    'INSERT INTO uploads (id, user_id, storage_key, filename, content_type, size, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    uploadId,
    user.id,
    `d1:${blobKey}`,
    'reply.ics',
    'text/calendar; method=REPLY; charset=UTF-8',
    bytes.byteLength,
    Date.now(),
  );
  const word = PARTSTAT_WORD[response];
  const verb = response === 'ACCEPTED' ? 'accepted' : response === 'DECLINED' ? 'declined' : 'tentatively accepted';
  const title = ev.summary || msg?.subject || 'Invitation';
  const draft = await saveDraft(env, user, {
    mailboxId: access.mailboxId,
    from,
    to: [{ name: ev.organizer!.name, address: ev.organizer!.email }],
    cc: [],
    bcc: [],
    subject: `${word}: ${title}`,
    html: `<p>${escapeHtml(name || from)} has ${verb} this invitation: <b>${escapeHtml(title)}</b>.</p>`,
    replyToMessageId: access.messageId,
    uploadIds: [uploadId],
  });
  const sent = await sendDraft(env, user, draft.id);
  if (sent.status === 'sent' || sent.status === 'queued' || sent.status === 'scheduled') {
    await run(
      env.DB,
      'INSERT INTO invite_responses (message_id, user_id, response, responded_at) VALUES (?, ?, ?, ?) ON CONFLICT (message_id, user_id) DO UPDATE SET response = excluded.response, responded_at = excluded.responded_at',
      access.messageId,
      user.id,
      response,
      Date.now(),
    );
  }
  return sent;
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// "Add to calendar": a link that works without a session for 15 minutes, so the phone's own
// browser (which doesn't share the app's sign-in) can open the .ics and offer to add it.
const LINK_TTL_S = 15 * 60;

async function sign(env: Env, payload: string): Promise<string> {
  if (!env.ENCRYPTION_KEY) throw new HttpError(500, 'no_key', 'ENCRYPTION_KEY is not set.');
  return toBase64Url(await hmacSha256(env.ENCRYPTION_KEY, `calendar-link|${payload}`));
}

export async function calendarLinkToken(env: Env, attachmentId: number, now = Date.now()): Promise<string> {
  const payload = `${attachmentId}.${Math.floor(now / 1000) + LINK_TTL_S}`;
  return `${toBase64Url(new TextEncoder().encode(payload))}.${await sign(env, payload)}`;
}

export async function attachmentFromToken(env: Env, token: string, now = Date.now()): Promise<number> {
  const [p, sig] = token.replace(/\.ics$/, '').split('.');
  if (!p || !sig) throw badRequest('Bad link.');
  let payload: string;
  try {
    payload = new TextDecoder().decode(fromBase64Url(p));
  } catch {
    throw badRequest('Bad link.');
  }
  if (!(await safeEqual(sig, await sign(env, payload)))) throw new HttpError(403, 'bad_link', 'This link is not valid.');
  const [id, exp] = payload.split('.').map(Number);
  if (!id || !exp || exp * 1000 < now) throw new HttpError(410, 'link_expired', 'This link has expired. Open the invite again.');
  return id;
}
