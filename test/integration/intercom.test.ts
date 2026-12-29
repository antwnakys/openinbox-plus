import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useFakeApis } from '../helpers/fake';
import { Client, deliver, email, setupInstance } from '../helpers/client';

type Thread = { id: number; subject: string; intercom: boolean; messageCount: number; unreadCount: number };

describe('intercom (internal mail between users of this server)', () => {
  let admin: Client;
  let bob: Client;
  let adminBox: { id: number; domainId: number };
  let bobBoxId: number;

  beforeEach(async () => {
    useFakeApis();
    admin = new Client();
    await setupInstance(admin);
    [adminBox] = await admin.get('/api/admin/mailboxes');
    const created = await admin.post('/api/admin/users', { name: 'Bob', role: 'member', newMailbox: { localPart: 'bob', domainId: adminBox.domainId } });
    bob = new Client();
    await bob.init();
    await bob.post('/api/auth/login', { email: 'bob@example.com', password: created.password });
    await bob.post('/api/account/password', { next: 'bobs new password 1' });
    [{ id: bobBoxId }] = await bob.get('/api/mailboxes');
  });

  async function sendIntercom(c: Client, mailboxId: number, from: string, to: string, subject: string, extra: Record<string, unknown> = {}) {
    const draft = await c.post('/api/drafts', { mailboxId, from, to: [{ name: '', address: to }], subject, html: '<p>Hi</p>', intercom: true, ...extra });
    return c.post(`/api/drafts/${draft.id}/send`, {});
  }

  it('delivers to another user without any sending provider, into Intercom instead of Inbox', async () => {
    const fetchSpy = vi.mocked(globalThis.fetch);
    fetchSpy.mockClear();
    // No provider is connected in this instance: ordinary email could not be sent at all.
    expect(await sendIntercom(admin, adminBox.id, 'admin@example.com', 'bob@example.com', 'Lunch on Friday?')).toEqual({ status: 'sent' });
    // Nothing went out over the network (no provider, no push).
    expect(fetchSpy.mock.calls.length).toBe(0);

    const bobIntercom = (await bob.get('/api/threads?mailbox=all&view=intercom')).threads as Thread[];
    expect(bobIntercom).toHaveLength(1);
    expect(bobIntercom[0]).toMatchObject({ subject: 'Lunch on Friday?', intercom: true, unreadCount: 1 });
    // Received Intercom also shows in the Inbox (tagged in the UI), except where Intercom is hidden.
    expect((await bob.get('/api/threads?mailbox=all&view=inbox')).threads).toMatchObject([{ subject: 'Lunch on Friday?', intercom: true }]);
    expect((await bob.get('/api/threads?mailbox=all&view=inbox&intercom=0')).threads).toHaveLength(0);
    const [bobBox] = await bob.get('/api/mailboxes');
    expect(bobBox.unread).toMatchObject({ intercom: 1, inbox: 1, inboxIntercom: 1 });

    // The sender's copy is in Sent and in their own Intercom folder, not their Inbox.
    const sent = (await admin.get('/api/threads?mailbox=all&view=sent')).threads as Thread[];
    expect(sent.find((t) => t.subject === 'Lunch on Friday?')).toMatchObject({ intercom: true });
    expect((await admin.get('/api/threads?mailbox=all&view=intercom')).threads).toMatchObject([{ subject: 'Lunch on Friday?' }]);
    expect((await admin.get('/api/threads?mailbox=all&view=inbox')).threads).toHaveLength(0);
  });

  it('threads replies on both sides and never mixes Intercom with email', async () => {
    await sendIntercom(admin, adminBox.id, 'admin@example.com', 'bob@example.com', 'Project plan');
    const [bobThread] = (await bob.get('/api/threads?mailbox=all&view=intercom')).threads as Thread[];
    const detail = await bob.get(`/api/threads/${bobThread.id}`);
    expect(await sendIntercom(bob, bobBoxId, 'bob@example.com', 'admin@example.com', 'Re: Project plan', { replyToMessageId: detail.messages[0].id })).toEqual({
      status: 'sent',
    });

    const adminIntercom = (await admin.get('/api/threads?mailbox=all&view=intercom')).threads as Thread[];
    expect(adminIntercom).toHaveLength(1);
    expect(adminIntercom[0]).toMatchObject({ subject: 'Project plan', messageCount: 2, unreadCount: 1 });

    // An outside email with the same subject from a participant starts its own (Inbox) thread.
    await deliver(email({ subject: 'Re: Project plan', messageId: 'ext1@sender.test' }), { from: 'bob@example.com', to: 'admin@example.com' });
    const inbox = (await admin.get('/api/threads?mailbox=all&view=inbox&intercom=0')).threads as Thread[];
    expect(inbox).toHaveLength(1);
    expect(inbox[0]).toMatchObject({ intercom: false, messageCount: 1 });
    // The full Inbox has both: the email thread and the Intercom conversation, kept apart.
    expect((await admin.get('/api/threads?mailbox=all&view=inbox')).threads).toHaveLength(2);
    expect((await admin.get('/api/threads?mailbox=all&view=intercom')).threads).toHaveLength(1);
  });

  it('refuses recipients outside this server and leaves the draft failed, not sent', async () => {
    const res = await sendIntercom(admin, adminBox.id, 'admin@example.com', 'someone@elsewhere.test', 'Outside');
    expect(res.status).toBe('failed');
    expect(res.error).toMatch(/stay on this server/);
    expect(res.error).toContain('someone@elsewhere.test');
  });
  it('nicknames: set by admins, unique, usable to sign in, and listed in the Intercom directory', async () => {
    const users = await admin.get('/api/admin/users');
    const bobId = users.find((u: { email: string }) => u.email === 'bob@example.com').id;
    const adminId = users.find((u: { email: string }) => u.email === 'admin@example.com').id;

    await admin.patch(`/api/admin/users/${bobId}`, { nickname: 'BSmith' });
    expect((await admin.get('/api/admin/users')).find((u: { id: number }) => u.id === bobId).nickname).toBe('bsmith');
    expect(await admin.status('PATCH', `/api/admin/users/${adminId}`, { nickname: 'bsmith' })).toBe(409);
    expect(await admin.status('PATCH', `/api/admin/users/${adminId}`, { nickname: 'no spaces!' })).toBe(400);

    // A new user can get a nickname right away.
    const carol = await admin.post('/api/admin/users', { name: 'Carol', role: 'member', newMailbox: { localPart: 'carol', domainId: adminBox.domainId }, nickname: 'carol' });
    expect((await admin.get('/api/admin/users')).find((u: { email: string }) => u.email === carol.email).nickname).toBe('carol');

    // Sign in with the nickname instead of the email.
    const viaNick = new Client();
    await viaNick.init();
    await viaNick.post('/api/auth/login', { email: 'BSmith', password: 'bobs new password 1' });
    expect((await viaNick.get('/api/auth/session')).user.email).toBe('bob@example.com');
    const wrong = new Client();
    await wrong.init();
    expect(await wrong.status('POST', '/api/auth/login', { email: 'bsmith', password: 'wrong password' })).toBe(401);

    // Everyone signed in sees the directory of people they can Intercom.
    const dir = await bob.get('/api/intercom/directory');
    expect(dir).toEqual(
      expect.arrayContaining([
        { name: 'Bob', nickname: 'bsmith', address: 'bob@example.com' },
        { name: 'Carol', nickname: 'carol', address: 'carol@example.com' },
      ]),
    );
    expect(dir.find((d: { address: string }) => d.address === 'admin@example.com')).toBeTruthy();

    // Clearing a nickname works.
    await admin.patch(`/api/admin/users/${bobId}`, { nickname: '' });
    expect((await admin.get('/api/admin/users')).find((u: { id: number }) => u.id === bobId).nickname).toBeNull();
  });

  // OpenInbox Plus: open and click tracking (from upstream) is for mail that leaves the server.
  it('never tracks Intercom, even with tracking on', async () => {
    await admin.patch('/api/admin/settings', { tracking: 'on' });
    await sendIntercom(admin, adminBox.id, 'admin@example.com', 'bob@example.com', 'Tracked?', { html: '<p>See <a href="https://example.org/doc">the doc</a></p>' });
    const [t] = (await bob.get('/api/threads?mailbox=all&view=intercom')).threads as Thread[];
    const { messages } = await bob.get(`/api/threads/${t.id}`);
    const body = await bob.get(`/api/messages/${messages[0].id}/body`);
    expect(JSON.stringify(body)).not.toContain('/api/t/');
    expect(JSON.stringify(body)).toContain('https://example.org/doc');
  });
});
