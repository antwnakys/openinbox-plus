import { beforeEach, describe, expect, it } from 'vitest';
import { useFakeApis } from '../helpers/fake';
import { Client, deliver, setupInstance } from '../helpers/client';

const ICS = [
  'BEGIN:VCALENDAR',
  'METHOD:REQUEST',
  'VERSION:2.0',
  'BEGIN:VEVENT',
  'UID:meeting-42@uni.test',
  'SEQUENCE:0',
  'DTSTART;TZID=Europe/Athens:20261120T110000',
  'DTEND;TZID=Europe/Athens:20261120T120000',
  'SUMMARY:Project meeting',
  'LOCATION:Room B2',
  'ORGANIZER;CN=Maria:mailto:maria@uni.test',
  'ATTENDEE;PARTSTAT=NEEDS-ACTION;RSVP=TRUE;CN=Admin:mailto:admin@example.com',
  'END:VEVENT',
  'END:VCALENDAR',
].join('\r\n');

function inviteEmail(): string {
  return [
    'From: Maria <maria@uni.test>',
    'To: admin@example.com',
    'Subject: Invitation: Project meeting',
    `Date: ${new Date().toUTCString()}`,
    'Message-ID: <invite42@uni.test>',
    'Authentication-Results: mx.cloudflare.net; dkim=pass header.d=uni.test; dmarc=pass header.from=uni.test; spf=pass smtp.mailfrom=maria@uni.test',
    'MIME-Version: 1.0',
    'Content-Type: multipart/alternative; boundary="b1"',
    '',
    '--b1',
    'Content-Type: text/plain; charset=utf-8',
    '',
    'You are invited to Project meeting.',
    '--b1',
    'Content-Type: text/calendar; charset=utf-8; method=REQUEST',
    '',
    ICS,
    '--b1--',
    '',
  ].join('\n');
}

describe('calendar invites', () => {
  let admin: Client;
  let fake: ReturnType<typeof useFakeApis>;
  beforeEach(async () => {
    fake = useFakeApis();
    admin = new Client();
    await setupInstance(admin);
    await admin.post('/api/admin/providers', { type: 'resend', config: { apiKey: 're_test_key_123' } });
  });

  async function inviteMessageId(): Promise<number> {
    await deliver(inviteEmail(), { from: 'maria@uni.test', to: 'admin@example.com' });
    const { threads } = await admin.get('/api/threads?mailbox=all&view=inbox');
    const detail = await admin.get(`/api/threads/${threads[0].id}`);
    return detail.messages[0].id;
  }

  it('shows the invite and sends a REPLY to the organizer when accepted', async () => {
    const id = await inviteMessageId();
    const invite = await admin.get(`/api/messages/${id}/invite`);
    expect(invite).toMatchObject({ method: 'REQUEST', me: 'admin@example.com', myResponse: null, canReply: true });
    expect(invite.event).toMatchObject({ summary: 'Project meeting', location: 'Room B2', organizer: { email: 'maria@uni.test' } });
    expect(new Date(invite.event.start.ms).toISOString()).toBe('2026-11-20T09:00:00.000Z');

    const sent = await admin.post(`/api/messages/${id}/invite/reply`, { response: 'ACCEPTED' });
    expect(sent.status).toBe('sent');
    const out = fake.state.resend.emails.at(-1) as { to: string[]; subject: string; attachments: { filename: string; content: string; content_type: string }[] };
    expect(out.to.join(',')).toContain('maria@uni.test');
    expect(out.subject).toBe('Accepted: Project meeting');
    expect(out.attachments).toHaveLength(1);
    expect(out.attachments[0].content_type).toMatch(/^text\/calendar; method=REPLY/);
    const ics = atob(out.attachments[0].content);
    expect(ics).toContain('METHOD:REPLY');
    expect(ics).toContain('UID:meeting-42@uni.test');
    expect(ics).toMatch(/ATTENDEE;PARTSTAT=ACCEPTED;CN="Admin Person":mailto:admin@example\.com/);

    // The card remembers the answer; answering again replaces it.
    expect((await admin.get(`/api/messages/${id}/invite`)).myResponse).toBe('ACCEPTED');
    await admin.post(`/api/messages/${id}/invite/reply`, { response: 'DECLINED' });
    expect((await admin.get(`/api/messages/${id}/invite`)).myResponse).toBe('DECLINED');
    expect((fake.state.resend.emails.at(-1) as { subject: string }).subject).toBe('Declined: Project meeting');
  });

  it('gives a short-lived signed link to the .ics that works without a session', async () => {
    const id = await inviteMessageId();
    const { url } = await admin.post(`/api/messages/${id}/invite/link`);
    expect(url).toMatch(/^\/api\/calendar\/[\w-]+\.[\w-]+\.ics$/);
    const anon = new Client();
    const res = await anon.request('GET', url);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/calendar; charset=utf-8');
    expect(await res.text()).toContain('UID:meeting-42@uni.test');
    // A changed signature or another attachment id is refused.
    expect(await anon.status('GET', url.replace(/\.([\w-]{4})/, '.AAAA'))).toBe(403);
    const forged = `/api/calendar/${btoa('1.9999999999').replace(/=+$/, '')}.${url.split('.')[1]}.ics`;
    expect(await anon.status('GET', forged)).toBe(403);
  });

  it('only answers invites in mailboxes you can send from, and not cancelled ones', async () => {
    const id = await inviteMessageId();
    const cancel = inviteEmail().replace('METHOD:REQUEST', 'METHOD:CANCEL').replace('invite42@uni.test', 'invite43@uni.test').replace('Invitation: Project', 'Cancelled: Project');
    await deliver(cancel, { from: 'maria@uni.test', to: 'admin@example.com' });
    const { threads } = await admin.get('/api/threads?mailbox=all&view=inbox');
    const cancelledThread = threads.find((t: { subject: string }) => t.subject.startsWith('Cancelled'));
    const cancelledId = (await admin.get(`/api/threads/${cancelledThread.id}`)).messages[0].id;
    expect((await admin.get(`/api/messages/${cancelledId}/invite`)).canReply).toBe(false);
    expect(await admin.status('POST', `/api/messages/${cancelledId}/invite/reply`, { response: 'ACCEPTED' })).toBe(409);
    // Someone without access to the mailbox can't see or answer it.
    const stranger = new Client();
    await stranger.init();
    expect(await stranger.status('GET', `/api/messages/${id}/invite`)).toBe(401);
  });
});
