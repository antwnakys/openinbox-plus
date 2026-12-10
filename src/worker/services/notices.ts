// Notices from the server itself, delivered as Intercom messages (free: no sending provider, no quota):
// "waiting too long" alerts on shared inboxes and the weekly team report.
import type { Env } from '../env';
import type { AppSettings } from '../db/settings';
import { saveSettings } from '../db/settings';
import { all, first, placeholders } from '../db/db';
import { buildMime } from '../mail/mime';
import { ingest, resolveRecipient } from './inbound';
import { teamReport } from './reports';
import { logError, log } from '../lib/log';

const esc = (v: string) => v.replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]!);

// Sends one notice to each user's own inbox (the inbox at their sign-in address).
export async function sendNotice(env: Env, settings: AppSettings, n: { from: { name: string; address: string }; userIds: number[]; subject: string; text: string; html: string }): Promise<number> {
  if (!n.userIds.length) return 0;
  const users = await all<{ id: number; name: string; email: string }>(env.DB, `SELECT id, name, email FROM users WHERE status = 'active' AND id IN (${placeholders(n.userIds.length)})`, ...n.userIds);
  let sent = 0;
  for (const u of users) {
    const recipient = await resolveRecipient(env.DB, u.email);
    if (!recipient || recipient.via === 'catchall') continue;
    const raw = buildMime({ from: n.from, to: [{ name: u.name, address: u.email }], subject: n.subject, text: n.text, html: n.html, messageId: `${crypto.randomUUID()}@notice.openinbox` });
    try {
      await ingest({ env, settings }, new TextEncoder().encode(raw), { rcpt: u.email, envelopeFrom: n.from.address, recipient, intercom: true });
      sent++;
    } catch (e) {
      logError('notice.deliver_failed', e, { to: u.email });
    }
  }
  return sent;
}

const link = (settings: AppSettings, threadId: number) => `${settings.appUrl ?? ''}/mail/all/allmail/${threadId}`;

// Shared inboxes with "alert after N hours": conversations whose last message is from outside and has
// waited longer than that get one alert, to the person they're assigned to, or else to every member.
// Only mail from the last 14 days, so turning alerts on doesn't announce an old backlog.
export async function checkWaiting(env: Env, settings: AppSettings, now = Date.now()): Promise<number> {
  const boxes = await all<{ id: number; address: string; display_name: string; alert_after_hours: number }>(env.DB, 'SELECT id, address, display_name, alert_after_hours FROM mailboxes WHERE alert_after_hours > 0');
  let alerts = 0;
  for (const box of boxes) {
    const limit = now - box.alert_after_hours * 3_600_000;
    const waiting = await all<{ id: number; subject: string; assigned_to: number | null; last_id: number; last_dir: string; last_at: number; last_from: string }>(
      env.DB,
      `SELECT t.id, t.subject, t.assigned_to, m.id AS last_id, m.direction AS last_dir, m.sent_at AS last_at, COALESCE(NULLIF(m.from_name, ''), m.from_addr) AS last_from
        FROM threads t JOIN messages m ON m.id = (SELECT x.id FROM messages x WHERE x.thread_id = t.id AND x.status NOT IN ('draft', 'scheduled') ORDER BY x.sent_at DESC, x.id DESC LIMIT 1)
        WHERE t.mailbox_id = ? AND t.folder = 'inbox' AND t.intercom = 0 AND t.snoozed_until IS NULL AND m.direction = 'in' AND m.sent_at < ? AND m.sent_at > ?
          AND NOT EXISTS (SELECT 1 FROM wait_alerts w WHERE w.thread_id = t.id AND w.message_id = m.id)
        ORDER BY m.sent_at LIMIT 10`,
      box.id,
      limit,
      now - 14 * 86_400_000,
    );
    if (!waiting.length) continue;
    const members = (await all<{ user_id: number }>(env.DB, 'SELECT user_id FROM mailbox_members WHERE mailbox_id = ?', box.id)).map((r) => r.user_id);
    for (const t of waiting) {
      // Someone who left the inbox no longer counts as assigned: everyone gets it then.
      const assigned = !!t.assigned_to && members.includes(t.assigned_to);
      const to = assigned ? [t.assigned_to!] : members;
      const hours = Math.floor((now - t.last_at) / 3_600_000);
      const subject = `Waiting ${hours} h for a reply: ${t.subject || '(no subject)'}`;
      const text = `${t.last_from} wrote to ${box.address} ${hours} hours ago and nobody has answered yet.\n\nOpen it: ${link(settings, t.id)}`;
      const html = `<p><b>${esc(t.last_from)}</b> wrote to <b>${esc(box.address)}</b> ${hours} hours ago and nobody has answered yet.</p><p><a href="${esc(link(settings, t.id))}">Open “${esc(t.subject || '(no subject)')}”</a></p><p style="color:#666;font-size:12px">You get this because ${assigned ? 'it is assigned to you' : `you're in ${esc(box.address)}`}. An admin can change the alert time in Admin → Inboxes.</p>`;
      await sendNotice(env, settings, { from: { name: `${box.display_name || box.address} (alert)`, address: box.address }, userIds: to, subject, text, html });
      await env.DB.prepare('INSERT OR IGNORE INTO wait_alerts (thread_id, message_id, sent_at) VALUES (?, ?, ?)').bind(t.id, t.last_id, now).run();
      alerts++;
    }
  }
  if (alerts) log('notices.waiting', { alerts });
  return alerts;
}

function duration(ms: number | null): string {
  if (ms === null) return '—';
  const min = ms / 60_000;
  if (min < 1) return '< 1 min';
  if (min < 90) return `${Math.round(min)} min`;
  const h = min / 60;
  return h < 36 ? `${h < 10 ? h.toFixed(1) : Math.round(h)} h` : `${(h / 24).toFixed(1)} d`;
}

// The last 7 days of Admin → Reports, to every owner and admin.
export async function sendWeeklyReport(env: Env, settings: AppSettings, now = Date.now()): Promise<number> {
  const r = await teamReport(env.DB, 7, now);
  const admins = (await all<{ id: number }>(env.DB, "SELECT id FROM users WHERE status = 'active' AND role IN ('owner', 'admin')")).map((u) => u.id);
  const from = await first<{ email: string }>(env.DB, "SELECT email FROM users WHERE role = 'owner' ORDER BY id LIMIT 1");
  if (!admins.length || !from) return 0;
  const received = r.inboxes.reduce((n, b) => n + b.received, 0);
  const sent = r.inboxes.reduce((n, b) => n + b.sent, 0);
  const waiting = r.inboxes.reduce((n, b) => n + b.unansweredNow, 0);
  const td = 'white-space:nowrap;word-break:normal;padding:6px 10px;border-bottom:1px solid #eee;text-align:left';
  const rows = r.inboxes
    .filter((b) => b.received || b.sent || b.unansweredNow)
    .map((b) => `<tr><td style="${td}">${esc(b.address)}</td><td style="${td}">${b.received}</td><td style="${td}">${b.sent}</td><td style="${td}">${b.conversations ? `${b.answered} / ${b.conversations}` : '—'}</td><td style="${td}">${duration(b.medianResponseMs)}</td><td style="${td}">${b.unansweredNow}</td></tr>`)
    .join('');
  const people = r.people
    .filter((p) => p.sent || p.replies)
    .map((p) => `<tr><td style="${td}">${esc(p.name)}</td><td style="${td}">${p.sent}</td><td style="${td}">${p.replies}</td><td style="${td}">${duration(p.medianResponseMs)}</td></tr>`)
    .join('');
  const th = 'white-space:nowrap;word-break:normal;padding:6px 10px;border-bottom:2px solid #ddd;text-align:left;color:#666;font-weight:600';
  const html = `<p>Last 7 days: <b>${received}</b> received, <b>${sent}</b> sent, <b>${waiting}</b> waiting more than a day for an answer.</p>
<table style="border-collapse:collapse;font-size:13px"><tr><th style="${th}">Inbox</th><th style="${th}">Received</th><th style="${th}">Sent</th><th style="${th}">Answered</th><th style="${th}">Median response</th><th style="${th}">Waiting</th></tr>${rows || `<tr><td style="${td}" colspan="6">No mail this week.</td></tr>`}</table>
${people ? `<p style="margin-top:16px"><b>Per person</b></p><table style="border-collapse:collapse;font-size:13px"><tr><th style="${th}">Person</th><th style="${th}">Sent</th><th style="${th}">First responses</th><th style="${th}">Median response</th></tr>${people}</table>` : ''}
<p style="color:#666;font-size:12px">The full report is in Admin → Reports. Turn this weekly message off in Admin → Settings.</p>`;
  const text = `Last 7 days: ${received} received, ${sent} sent, ${waiting} waiting more than a day for an answer.\n\n${r.inboxes.map((b) => `${b.address}: ${b.received} in, ${b.sent} out, median response ${duration(b.medianResponseMs)}, ${b.unansweredNow} waiting`).join('\n')}`;
  const n = await sendNotice(env, settings, { from: { name: `${settings.instanceName} reports`, address: from.email }, userIds: admins, subject: `Weekly report: ${received} in, ${sent} out, ${waiting} waiting`, text, html });
  await saveSettings(env.DB, { weeklyReportLast: now });
  return n;
}

// Mondays from 06:00 UTC (08:00 in Athens), once a week.
export async function weeklyReportDue(settings: AppSettings, now = Date.now()): Promise<boolean> {
  const d = new Date(now);
  return settings.weeklyReport !== 'off' && d.getUTCDay() === 1 && d.getUTCHours() >= 6 && (settings.weeklyReportLast ?? 0) < now - 6 * 86_400_000;
}
