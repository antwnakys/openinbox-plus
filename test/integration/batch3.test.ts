import { beforeEach, describe, expect, it } from 'vitest';
import { env } from 'cloudflare:test';
import { useFakeApis } from '../helpers/fake';
import { Client, deliver, email, setupInstance } from '../helpers/client';

describe('team features: read state per person, history, presence and reports', () => {
  let admin: Client;
  let bob: Client;
  let adminBox: { id: number; domainId: number };
  let shared: { id: number };
  let adminId: number;
  let bobId: number;

  beforeEach(async () => {
    useFakeApis();
    admin = new Client();
    await setupInstance(admin);
    await admin.post('/api/admin/providers', { type: 'resend', config: { apiKey: 're_test_key_123' } });
    [adminBox] = await admin.get('/api/admin/mailboxes');
    const created = await admin.post('/api/admin/users', { name: 'Bob', role: 'member', newMailbox: { localPart: 'bob', domainId: adminBox.domainId } });
    bob = new Client();
    await bob.init();
    await bob.post('/api/auth/login', { email: 'bob@example.com', password: created.password });
    await bob.post('/api/account/password', { next: 'bobs new password 1' });
    const users = await admin.get('/api/admin/users');
    adminId = users.find((u: { email: string }) => u.email === 'admin@example.com').id;
    bobId = users.find((u: { email: string }) => u.email === 'bob@example.com').id;
    await admin.post('/api/admin/mailboxes', { localPart: 'support', domainId: adminBox.domainId, displayName: 'Support', kind: 'shared', members: [{ userId: adminId, canSend: true }, { userId: bobId, canSend: true }] });
    shared = (await admin.get('/api/mailboxes')).find((b: { address: string }) => b.address.startsWith('support'));
  });

  async function supportThread(subject: string, who: Client = admin) {
    await deliver(email({ to: 'support@example.com', subject }), { from: 'ann@sender.test', to: 'support@example.com' });
    const { threads } = await who.get(`/api/threads?mailbox=${shared.id}&view=inbox`);
    return threads.find((t: { subject: string }) => t.subject === subject);
  }
  const inboxUnread = async (who: Client) => (await who.get('/api/mailboxes')).find((b: { id: number }) => b.id === shared.id).unread.inbox ?? 0;

  it('keeps read and unread per person on a shared inbox', async () => {
    const t = await supportThread('Where is my order?');
    expect(t.unreadCount).toBe(1);
    expect(await inboxUnread(admin)).toBe(1);
    expect(await inboxUnread(bob)).toBe(1);

    // Admin reads it: read for admin, still unread for Bob.
    await admin.post('/api/threads/actions', { threadIds: [t.id], action: 'read' });
    expect((await admin.get(`/api/threads?mailbox=${shared.id}&view=inbox`)).threads[0].unreadCount).toBe(0);
    expect(await inboxUnread(admin)).toBe(0);
    expect((await bob.get(`/api/threads?mailbox=${shared.id}&view=inbox`)).threads[0].unreadCount).toBe(1);
    expect(await inboxUnread(bob)).toBe(1);
    expect((await bob.get(`/api/threads/${t.id}`)).messages[0].isRead).toBe(false);
    expect((await admin.get(`/api/threads/${t.id}`)).messages[0].isRead).toBe(true);
    // Search follows the same per-person state, with or without words.
    const found = async (who: typeof admin, q: string) => (await who.get(`/api/search?mailbox=all&q=${encodeURIComponent(q)}`)).threads.map((x: { id: number }) => x.id);
    expect(await found(bob, 'is:unread')).toContain(t.id);
    expect(await found(bob, 'order is:unread')).toContain(t.id);
    expect(await found(bob, 'is:read')).not.toContain(t.id);
    expect(await found(admin, 'is:unread')).not.toContain(t.id);
    expect(await found(admin, 'order is:read')).toContain(t.id);

    // Bob reads, then marks unread again: admin stays read.
    await bob.post('/api/threads/actions', { threadIds: [t.id], action: 'read' });
    expect(await inboxUnread(bob)).toBe(0);
    await bob.post('/api/threads/actions', { threadIds: [t.id], action: 'unread' });
    expect(await inboxUnread(bob)).toBe(1);
    expect(await inboxUnread(admin)).toBe(0);

    // A new message in the conversation is unread for both.
    await deliver(email({ to: 'support@example.com', subject: 'Re: Where is my order?', inReplyTo: 'x', body: 'Any news?' }), { from: 'ann@sender.test', to: 'support@example.com' });
    const again = (await admin.get(`/api/threads?mailbox=${shared.id}&view=inbox`)).threads;
    expect(again.reduce((n: number, x: { unreadCount: number }) => n + x.unreadCount, 0)).toBeGreaterThanOrEqual(1);
  });

  it('records the history of a conversation and earlier correspondence', async () => {
    const t = await supportThread('Refund please');
    await deliver(email({ to: 'support@example.com', subject: 'An older question' }), { from: 'ann@sender.test', to: 'support@example.com' });
    await bob.post('/api/threads/actions', { threadIds: [t.id], action: 'read' });
    await bob.post('/api/threads/actions', { threadIds: [t.id], action: 'read' }); // second open within 30 min: not logged twice
    const { id: label } = await admin.post(`/api/mailboxes/${shared.id}/labels`, { name: 'Billing', color: 'green' });
    const { id: secret } = await admin.post(`/api/mailboxes/${shared.id}/labels`, { name: 'Secret', color: 'red', personal: true });
    await admin.post('/api/threads/actions', { threadIds: [t.id], action: 'label', labelId: label });
    await admin.post('/api/threads/actions', { threadIds: [t.id], action: 'label', labelId: secret }); // personal: never in the history
    await admin.post('/api/threads/actions', { threadIds: [t.id], action: 'assign', userId: bobId });
    await admin.post(`/api/threads/${t.id}/notes`, { body: 'Check the order first' });
    const detail = await admin.get(`/api/threads/${t.id}`);
    const d = await admin.post('/api/drafts', { mailboxId: shared.id, from: 'support@example.com', to: [{ name: '', address: 'ann@sender.test' }], subject: 'Re: Refund please', html: '<p>Done.</p>', replyToMessageId: detail.messages[0].id });
    await admin.post(`/api/drafts/${d.id}/send`, {});
    await admin.post('/api/threads/actions', { threadIds: [t.id], action: 'archive' });

    const h = await bob.get(`/api/threads/${t.id}/history`);
    const seen = h.events.map((e: { name: string; action: string; details: string }) => `${e.name}:${e.action}${e.details ? `:${e.details}` : ''}`).reverse();
    expect(seen).toEqual(['Bob:opened', 'Admin Person:label:Billing', 'Admin Person:assign:Bob', 'Admin Person:note', 'Admin Person:replied', 'Admin Person:archive']);
    expect(h.correspondence).toEqual([expect.objectContaining({ address: 'ann@sender.test', conversations: 1 })]);

    // Someone without access gets nothing.
    const carol = await admin.post('/api/admin/users', { name: 'Carol', role: 'member', newMailbox: { localPart: 'carol', domainId: adminBox.domainId } });
    const c = new Client();
    await c.init();
    await c.post('/api/auth/login', { email: 'carol@example.com', password: carol.password });
    await c.post('/api/account/password', { next: 'carols new password 1' });
    expect(await c.status('GET', `/api/threads/${t.id}/history`)).toBeGreaterThanOrEqual(403);
  });

  it('shows who else is looking at or replying to a conversation', async () => {
    const t = await supportThread('Urgent: site down');
    await bob.post(`/api/threads/${t.id}/presence`, { kind: 'replying' });
    expect(await admin.get(`/api/threads/${t.id}/presence`)).toEqual([expect.objectContaining({ userId: bobId, name: 'Bob', kind: 'replying' })]);
    // Nobody sees themselves.
    expect(await bob.get(`/api/threads/${t.id}/presence`)).toEqual([]);
    // Old presence expires.
    await env.DB.prepare('UPDATE presence SET updated_at = ? WHERE user_id = ?').bind(Date.now() - 60_000, bobId).run();
    expect(await admin.get(`/api/threads/${t.id}/presence`)).toEqual([]);
    await bob.post(`/api/threads/${t.id}/presence`, { kind: 'viewing' });
    await bob.del(`/api/threads/${t.id}/presence`);
    expect(await admin.get(`/api/threads/${t.id}/presence`)).toEqual([]);
  });

  it('reports volume, response times and backlog for admins only', async () => {
    const t = await supportThread('Question about pricing');
    const detail = await admin.get(`/api/threads/${t.id}`);
    // Pretend the question came in two hours ago.
    await env.DB.prepare('UPDATE messages SET sent_at = ? WHERE id = ?').bind(Date.now() - 2 * 3_600_000, detail.messages[0].id).run();
    const d = await bob.post('/api/drafts', { mailboxId: shared.id, from: 'support@example.com', to: [{ name: '', address: 'ann@sender.test' }], subject: 'Re: Question about pricing', html: '<p>It is free.</p>', replyToMessageId: detail.messages[0].id });
    await bob.post(`/api/drafts/${d.id}/send`, {});
    await supportThread('Nobody answered me yet');

    const r = await admin.get('/api/admin/reports?days=30');
    const support = r.inboxes.find((b: { mailboxId: number }) => b.mailboxId === shared.id);
    expect(support).toMatchObject({ received: 2, sent: 1, conversations: 2, answered: 1 });
    expect(support.medianResponseMs).toBeGreaterThan(1.9 * 3_600_000);
    expect(support.medianResponseMs).toBeLessThan(2.1 * 3_600_000);
    const b = r.people.find((p: { userId: number }) => p.userId === bobId);
    expect(b).toMatchObject({ sent: 1, replies: 1 });
    expect(await bob.status('GET', '/api/admin/reports')).toBe(403);
  });
});
