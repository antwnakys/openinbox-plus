import { beforeEach, describe, expect, it } from 'vitest';
import { useFakeApis } from '../helpers/fake';
import { Client, deliver, email, setupInstance } from '../helpers/client';

// Linking and unlinking must never reveal anything about a conversation someone can't open.
describe('link privacy', () => {
  let admin: Client;
  let bob: Client;
  let shared: { id: number };

  beforeEach(async () => {
    useFakeApis();
    admin = new Client();
    await setupInstance(admin);
    const [adminBox] = await admin.get('/api/admin/mailboxes');
    const created = await admin.post('/api/admin/users', { name: 'Bob', role: 'member', newMailbox: { localPart: 'bob', domainId: adminBox.domainId } });
    bob = new Client();
    await bob.init();
    await bob.post('/api/auth/login', { email: 'bob@example.com', password: created.password });
    await bob.post('/api/account/password', { next: 'bobs new password 1' });
    const users = await admin.get('/api/admin/users');
    const ids = users.map((u: { id: number }) => ({ userId: u.id, canSend: true }));
    await admin.post('/api/admin/mailboxes', { localPart: 'support', domainId: adminBox.domainId, displayName: 'Support', kind: 'shared', members: ids });
    shared = (await admin.get('/api/mailboxes')).find((b: { address: string }) => b.address.startsWith('support'));
  });

  async function thread(to: string, subject: string) {
    await deliver(email({ to, subject }), { from: 'ann@sender.test', to });
    const { threads } = await admin.get('/api/threads?mailbox=all&view=allmail');
    return threads.find((t: { subject: string }) => t.subject === subject).id as number;
  }

  it("never shows a private conversation's subject in a shared conversation's history", async () => {
    const team = await thread('support@example.com', 'Customer question');
    const secret = await thread('admin@example.com', 'Salary review for Bob');
    await admin.post(`/api/threads/${team}/links`, { threadId: secret });

    const bobView = JSON.stringify(await bob.get(`/api/threads/${team}/history`));
    expect(bobView).not.toContain('Salary review');
    expect(bobView).toContain("a conversation you can't open");
    // The person who can open both still sees the subject.
    expect(JSON.stringify(await admin.get(`/api/threads/${team}/history`))).toContain('Salary review for Bob');
    void shared;
  });

  it("can't unlink, or probe, conversations you can't open", async () => {
    const team = await thread('support@example.com', 'Order 55');
    const secret = await thread('admin@example.com', 'Private: lawyer letter');
    await admin.post(`/api/threads/${team}/links`, { threadId: secret });

    // Bob tries to remove the link, and to learn the subject of any conversation by "unlinking" it.
    expect(await bob.status('DELETE', `/api/threads/${team}/links/${secret}`)).toBe(404);
    expect(JSON.stringify(await bob.get(`/api/threads/${team}/history`))).not.toContain('lawyer');
    expect((await admin.get(`/api/threads/${team}/links`)).map((t: { id: number }) => t.id)).toEqual([secret]);

    // Unlinking something that was never linked is a 404 and logs nothing.
    const other = await thread('support@example.com', 'Unrelated');
    const before = (await admin.get(`/api/threads/${team}/history`)).events.length;
    expect(await admin.status('DELETE', `/api/threads/${team}/links/${other}`)).toBe(404);
    expect((await admin.get(`/api/threads/${team}/history`)).events.length).toBe(before);

    // The owner can unlink; both histories say so.
    await admin.del(`/api/threads/${team}/links/${secret}`);
    expect(await admin.get(`/api/threads/${team}/links`)).toEqual([]);
    const h = (await admin.get(`/api/threads/${secret}/history`)).events.map((e: { action: string }) => e.action);
    expect(h).toContain('unlinked');
  });
});

describe('switching an inbox to shared', () => {
  it("keeps what's read as read, for current members and for people who join later", async () => {
    useFakeApis();
    const admin = new Client();
    await setupInstance(admin);
    const [adminBox] = await admin.get('/api/admin/mailboxes');
    const users = await admin.get('/api/admin/users');
    const created = await admin.post('/api/admin/users', { name: 'Bob', role: 'member', newMailbox: { localPart: 'bob', domainId: adminBox.domainId } });
    const bob = new Client();
    await bob.init();
    await bob.post('/api/auth/login', { email: 'bob@example.com', password: created.password });
    await bob.post('/api/account/password', { next: 'bobs new password 1' });
    const bobId = (await admin.get('/api/admin/users')).find((u: { email: string }) => u.email === 'bob@example.com').id;

    await admin.post('/api/admin/mailboxes', { localPart: 'sales', domainId: adminBox.domainId, displayName: 'Sales', members: [{ userId: users[0].id, canSend: true }] });
    const sales = (await admin.get('/api/mailboxes')).find((b: { address: string }) => b.address.startsWith('sales'));
    for (const s of ['Old and read', 'Still unread']) await deliver(email({ to: 'sales@example.com', subject: s }), { from: 'ann@sender.test', to: 'sales@example.com' });
    const read = (await admin.get(`/api/threads?mailbox=${sales.id}&view=inbox`)).threads.find((t: { subject: string }) => t.subject === 'Old and read');
    await admin.post('/api/threads/actions', { threadIds: [read.id], action: 'read' });
    const unreadOf = async (who: Client) => (await who.get('/api/mailboxes')).find((b: { id: number }) => b.id === sales.id)?.unread.inbox ?? 0;
    expect(await unreadOf(admin)).toBe(1);

    await admin.patch(`/api/admin/mailboxes/${sales.id}`, { kind: 'shared' });
    expect(await unreadOf(admin)).toBe(1); // not 2

    await admin.put(`/api/admin/mailboxes/${sales.id}/members`, { members: [{ userId: users[0].id, canSend: true }, { userId: bobId, canSend: true }] });
    expect(await unreadOf(bob)).toBe(1);
    // Admin's own state didn't change when Bob joined.
    expect(await unreadOf(admin)).toBe(1);
  });
});
