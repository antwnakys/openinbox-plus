import { beforeEach, describe, expect, it } from 'vitest';
import { env } from 'cloudflare:test';
import { useFakeApis } from '../helpers/fake';
import { Client, deliver, email, setupInstance } from '../helpers/client';

describe('the same email in several inboxes is stored once', () => {
  let admin: Client;
  let adminBox: { id: number; domainId: number };

  beforeEach(async () => {
    useFakeApis();
    admin = new Client();
    await setupInstance(admin);
    [adminBox] = await admin.get('/api/admin/mailboxes');
    const me = (await admin.get('/api/admin/users'))[0];
    await admin.post('/api/admin/mailboxes', { localPart: 'sales', domainId: adminBox.domainId, displayName: 'Sales', members: [{ userId: me.id, canSend: true }] });
  });

  const rawRows = async () => (await env.DB.prepare('SELECT key FROM raw_messages').all<{ key: string }>()).results.map((r) => r.key);
  const messagesFor = (subject: string) => env.DB.prepare('SELECT id, thread_id, mailbox_id, raw_key FROM messages WHERE subject = ? ORDER BY mailbox_id').bind(subject).all<{ id: number; thread_id: number; mailbox_id: number; raw_key: string }>();

  it('shares one stored original between inboxes and keeps it until the last copy is deleted', async () => {
    const raw = email({ to: 'admin@example.com, sales@example.com', subject: 'Price list 2027', body: 'The new price list is attached.' });
    await deliver(raw, { from: 'ann@sender.test', to: 'admin@example.com' });
    await deliver(raw, { from: 'ann@sender.test', to: 'sales@example.com' });

    const { results: copies } = await messagesFor('Price list 2027');
    expect(copies).toHaveLength(2);
    expect(new Set(copies.map((m) => m.mailbox_id)).size).toBe(2);
    expect(copies[0].raw_key).toBe(copies[1].raw_key);
    expect(copies[0].raw_key).toMatch(/^raw\/sha256\/[0-9a-f]{64}\.eml$/);
    expect((await rawRows()).filter((k) => k === copies[0].raw_key)).toHaveLength(1);

    // Each inbox still has its own conversation, read state and actions.
    await admin.post('/api/threads/actions', { threadIds: [copies[0].thread_id], action: 'read' });
    const sales = (await admin.get(`/api/threads?mailbox=${copies[1].mailbox_id}&view=inbox`)).threads.find((t: { id: number }) => t.id === copies[1].thread_id);
    expect(sales.unreadCount).toBe(1);

    // Delete the first copy for good: the original stays for the other inbox.
    await admin.post('/api/threads/actions', { threadIds: [copies[0].thread_id], action: 'trash' });
    await admin.post('/api/threads/actions', { threadIds: [copies[0].thread_id], action: 'delete' });
    expect(await rawRows()).toContain(copies[1].raw_key);
    const res = await admin.request('GET', `/api/messages/${copies[1].id}/raw`);
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('message/rfc822');
    // Read the bytes, not .text(): the runtime warns when .text() reads a message/rfc822 body.
    expect(new TextDecoder().decode(await res.arrayBuffer())).toContain('The new price list is attached.');

    // Delete the last copy: now the original goes too.
    await admin.post('/api/threads/actions', { threadIds: [copies[1].thread_id], action: 'trash' });
    await admin.post('/api/threads/actions', { threadIds: [copies[1].thread_id], action: 'delete' });
    expect(await rawRows()).not.toContain(copies[1].raw_key);
  });

  it('keeps the original when a duplicate delivery to the same inbox is dropped', async () => {
    const raw = email({ subject: 'Delivered twice', body: 'Same message, same inbox.' });
    await deliver(raw, { from: 'ann@sender.test', to: 'admin@example.com' });
    await deliver(raw, { from: 'ann@sender.test', to: 'admin@example.com' });
    const { results } = await messagesFor('Delivered twice');
    expect(results).toHaveLength(1);
    expect(await rawRows()).toContain(results[0].raw_key);
  });

  it('stores different emails separately', async () => {
    await deliver(email({ subject: 'One', body: 'first' }), { from: 'ann@sender.test', to: 'admin@example.com' });
    await deliver(email({ subject: 'Two', body: 'second' }), { from: 'ann@sender.test', to: 'admin@example.com' });
    const one = (await messagesFor('One')).results[0];
    const two = (await messagesFor('Two')).results[0];
    expect(one.raw_key).not.toBe(two.raw_key);
  });
});
