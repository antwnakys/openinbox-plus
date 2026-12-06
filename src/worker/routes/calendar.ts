// "Add to calendar" links: the .ics of an invite, for 15 minutes, without a session (the phone's own
// browser or calendar app opens it, and it doesn't share the app's sign-in). The link is signed with
// ENCRYPTION_KEY and names one attachment, which must be a calendar file.
import { Hono } from 'hono';
import type { AppBindings } from '../types';
import { first } from '../db/db';
import { loadSettings } from '../db/settings';
import { notFound } from '../lib/errors';
import { attachmentBytes } from '../services/send';
import { attachmentFromToken } from '../services/invites';
import { isCalendarAttachment } from '../../shared/ics';

export const calendar = new Hono<AppBindings>();

calendar.get('/:token', async (c) => {
  const id = await attachmentFromToken(c.env, c.req.param('token'));
  const a = await first<{ filename: string | null; content_type: string }>(c.env.DB, 'SELECT filename, content_type FROM attachments WHERE id = ?', id);
  if (!a || !isCalendarAttachment({ contentType: a.content_type, filename: a.filename })) throw notFound('Invite not found.');
  const bytes = await attachmentBytes(c.env, await loadSettings(c.env.DB), id);
  if (!bytes) throw notFound('Invite not found.');
  return new Response(bytes, {
    headers: {
      'Content-Type': 'text/calendar; charset=utf-8',
      'Content-Disposition': 'inline; filename="invite.ics"',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Cache-Control': 'private, no-store',
    },
  });
});
