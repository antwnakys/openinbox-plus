import { beforeEach, describe, expect, it } from 'vitest';
import { useFakeApis } from '../helpers/fake';
import { Client, deliver, email, setupInstance } from '../helpers/client';

describe('templates, printing, activity on messages and earlier emails', () => {
  let admin: Client;
  let bob: Client;
  let carol: Client;
  let adminBox: { id: number; domainId: number };
  let shared: { id: number };
  let bobId: number;

  async function member(name: string, local: string): Promise<Client> {
    const created = await admin.post('/api/admin/users', { name, role: 'member', newMailbox: { localPart: local, domainId: adminBox.domainId } });
    const c = new Client();
    await c.init();
    await c.post('/api/auth/login', { email: `${local}@example.com`, password: created.password });
    await c.post('/api/account/password', { next: `${local}s new password 1` });
    return c;
  }

  beforeEach(async () => {
    useFakeApis();
    admin = new Client();
    await setupInstance(admin);
    await admin.post('/api/admin/providers', { type: 'resend', config: { apiKey: 're_test_key_123' } });
    [adminBox] = await admin.get('/api/admin/mailboxes');
    bob = await member('Bob', 'bob');
    carol = await member('Carol', 'carol');
    const users = await admin.get('/api/admin/users');
    const adminId = users.find((u: { email: string }) => u.email === 'admin@example.com').id;
    bobId = users.find((u: { email: string }) => u.email === 'bob@example.com').id;
    await admin.post('/api/admin/mailboxes', { localPart: 'support', domainId: adminBox.domainId, displayName: 'Support', kind: 'shared', members: [{ userId: adminId, canSend: true }, { userId: bobId, canSend: true }] });
    shared = (await admin.get('/api/mailboxes')).find((b: { address: string }) => b.address.startsWith('support'));
  });

  it('keeps personal templates private and shares inbox templates with its members only', async () => {
    const { id: mine } = await admin.post('/api/templates', { name: 'Thanks', subject: 'Thank you', html: '<p>Thanks for writing!</p>' });
    const { id: team } = await admin.post('/api/templates', { name: 'Refund policy', subject: 'About refunds', html: '<p>Refunds take 5 days.</p>', mailboxId: shared.id });
    expect((await admin.get('/api/templates')).map((t: { name: string }) => t.name)).toEqual(['Refund policy', 'Thanks']);
    expect((await bob.get('/api/templates')).map((t: { name: string; mine: boolean; owner: string }) => [t.name, t.mine, t.owner])).toEqual([['Refund policy', false, 'Admin Person']]);
    expect(await carol.get('/api/templates')).toEqual([]);

    // Bob (a member) may edit the shared one but not admin's personal one; Carol neither.
    await bob.put(`/api/templates/${team}`, { name: 'Refund policy', subject: 'About refunds', html: '<p>Refunds take 3 days.</p>', mailboxId: shared.id });
    expect((await admin.get('/api/templates')).find((t: { id: number }) => t.id === team).html).toContain('3 days');
    expect(await bob.status('PUT', `/api/templates/${mine}`, { name: 'Mine now', subject: '', html: '' })).toBe(404);
    expect(await carol.status('DELETE', `/api/templates/${team}`)).toBe(404);
    // Nobody can share a template into an inbox they're not in.
    expect(await carol.status('POST', '/api/templates', { name: 'Sneaky', mailboxId: shared.id })).toBe(404);
    await admin.del(`/api/templates/${mine}`);
    expect((await admin.get('/api/templates')).map((t: { name: string }) => t.name)).toEqual(['Refund policy']);
  });

  it('shows on each message who read, replied to and printed it (shared inbox), and logs printing', async () => {
    await deliver(email({ to: 'support@example.com', subject: 'Broken checkout', messageId: 'q1@sender.test' }), { from: 'ann@sender.test', to: 'support@example.com' });
    const { threads } = await bob.get(`/api/threads?mailbox=${shared.id}&view=inbox`);
    const t = threads[0];
    await bob.post('/api/threads/actions', { threadIds: [t.id], action: 'read' });
    const detail = await bob.get(`/api/threads/${t.id}`);
    const msgId = detail.messages[0].id;
    await bob.post(`/api/messages/${msgId}/printed`);
    const d = await bob.post('/api/drafts', { mailboxId: shared.id, from: 'support@example.com', to: [{ name: '', address: 'ann@sender.test' }], subject: 'Re: Broken checkout', html: '<p>Fixed.</p>', replyToMessageId: msgId });
    await bob.post(`/api/drafts/${d.id}/send`, {});

    const seenByAdmin = (await admin.get(`/api/threads/${t.id}`)).messages.find((m: { id: number }) => m.id === msgId);
    expect(seenByAdmin.activity).toEqual({ readBy: ['Bob'], repliedBy: ['Bob'], forwardedBy: [], printedBy: ['Bob'] });
    // Bob doesn't see himself listed.
    const seenByBob = (await bob.get(`/api/threads/${t.id}`)).messages.find((m: { id: number }) => m.id === msgId);
    expect(seenByBob.activity).toEqual({ readBy: [], repliedBy: [], forwardedBy: [], printedBy: [] });
    expect((await admin.get(`/api/threads/${t.id}/history`)).events.map((e: { action: string }) => e.action)).toContain('printed');
    // Printing needs access.
    expect(await carol.status('POST', `/api/messages/${msgId}/printed`)).toBeGreaterThanOrEqual(403);
    // Personal inboxes don't get the colleague line.
    await deliver(email({ to: 'admin@example.com', subject: 'Just for me' }), { from: 'ann@sender.test', to: 'admin@example.com' });
    const own = (await admin.get(`/api/threads?mailbox=${adminBox.id}&view=inbox`)).threads[0];
    expect((await admin.get(`/api/threads/${own.id}`)).messages[0].activity).toBeUndefined();
  });

  it('lists earlier emails with the same person in the history', async () => {
    await deliver(email({ to: 'support@example.com', subject: 'First question' }), { from: 'ann@sender.test', to: 'support@example.com' });
    await deliver(email({ to: 'support@example.com', subject: 'Second question' }), { from: 'ann@sender.test', to: 'support@example.com' });
    await deliver(email({ to: 'support@example.com', subject: 'From someone else', from: 'Zed <zed@else.test>' }), { from: 'zed@else.test', to: 'support@example.com' });
    const { threads } = await admin.get(`/api/threads?mailbox=${shared.id}&view=inbox`);
    const second = threads.find((x: { subject: string }) => x.subject === 'Second question');
    const h = await admin.get(`/api/threads/${second.id}/history`);
    expect(h.earlier.map((e: { subject: string }) => e.subject)).toEqual(['First question']);
    // Carol (no access) can't read it.
    expect(await carol.status('GET', `/api/threads/${second.id}/history`)).toBeGreaterThanOrEqual(403);
  });
});
