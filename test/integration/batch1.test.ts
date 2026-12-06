import { beforeEach, describe, expect, it } from 'vitest';
import { useFakeApis } from '../helpers/fake';
import { Client, deliver, email, setupInstance } from '../helpers/client';
import { mailId } from '../../src/shared/mailid';

function withAttachment(subject: string): string {
  return [
    'From: Ann Sender <ann@sender.test>',
    'To: admin@example.com',
    `Subject: ${subject}`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: <att.${Date.now()}.${Math.random()}@sender.test>`,
    'Authentication-Results: mx.cloudflare.net; dkim=pass header.d=sender.test; dmarc=pass header.from=sender.test; spf=pass smtp.mailfrom=ann@sender.test',
    'MIME-Version: 1.0',
    'Content-Type: multipart/mixed; boundary="b1"',
    '',
    '--b1',
    'Content-Type: text/plain; charset=utf-8',
    '',
    'The invoice is attached.',
    '--b1',
    'Content-Type: application/pdf; name="invoice-42.pdf"',
    'Content-Disposition: attachment; filename="invoice-42.pdf"',
    'Content-Transfer-Encoding: base64',
    '',
    btoa('%PDF-1.4 invoice 42'),
    '--b1--',
    '',
  ].join('\n');
}

describe('mail IDs, saved searches, reminders and attachments from other mail', () => {
  let admin: Client;
  let bob: Client;
  let fake: ReturnType<typeof useFakeApis>;
  let adminBox: { id: number; domainId: number };

  beforeEach(async () => {
    fake = useFakeApis();
    admin = new Client();
    await setupInstance(admin);
    await admin.post('/api/admin/providers', { type: 'resend', config: { apiKey: 're_test_key_123' } });
    [adminBox] = await admin.get('/api/admin/mailboxes');
    const created = await admin.post('/api/admin/users', { name: 'Bob', role: 'member', newMailbox: { localPart: 'bob', domainId: adminBox.domainId } });
    bob = new Client();
    await bob.init();
    await bob.post('/api/auth/login', { email: 'bob@example.com', password: created.password });
    await bob.post('/api/account/password', { next: 'bobs new password 1' });
  });

  async function firstMessage(subject: string) {
    const { threads } = await admin.get('/api/threads?mailbox=all&view=inbox');
    const t = threads.find((x: { subject: string }) => x.subject === subject);
    const detail = await admin.get(`/api/threads/${t.id}`);
    return { threadId: t.id as number, messageId: detail.messages[0].id as number };
  }

  it('finds a mail by its ID anywhere, and only for people who can see it', async () => {
    await deliver(email({ subject: 'Order 1001' }), { from: 'ann@sender.test', to: 'admin@example.com' });
    await deliver(email({ subject: 'Order 1002' }), { from: 'ann@sender.test', to: 'admin@example.com' });
    const { threadId, messageId } = await firstMessage('Order 1001');
    const id = mailId(messageId);

    const r1 = await admin.get(`/api/search?mailbox=all&q=${encodeURIComponent(id)}`);
    expect(r1.threads.map((t: { id: number }) => t.id)).toEqual([threadId]);
    const r2 = await admin.get(`/api/search?mailbox=all&q=${encodeURIComponent(`id:${id.toLowerCase()}`)}`);
    expect(r2.threads).toHaveLength(1);

    // Still found in Trash.
    await admin.post('/api/threads/actions', { threadIds: [threadId], action: 'trash' });
    expect((await admin.get(`/api/search?mailbox=all&q=${encodeURIComponent(id)}`)).threads).toHaveLength(1);

    // Bob can't see admin's inbox, so the ID finds nothing for him.
    expect((await bob.get(`/api/search?mailbox=all&q=${encodeURIComponent(id)}`)).threads).toHaveLength(0);
  });

  it('saves, renames and deletes searches per person', async () => {
    const { id } = await admin.post('/api/saved-searches', { name: 'Invoices', query: 'from:resend has:attachment' });
    await admin.post('/api/saved-searches', { name: 'Unread', query: 'is:unread' });
    expect((await admin.get('/api/saved-searches')).map((s: { name: string }) => s.name)).toEqual(['Invoices', 'Unread']);
    expect(await bob.get('/api/saved-searches')).toEqual([]);

    // Bob can't touch admin's.
    expect(await bob.status('PATCH', `/api/saved-searches/${id}`, { name: 'Mine now' })).toBe(404);
    await bob.del(`/api/saved-searches/${id}`);
    expect(await admin.get('/api/saved-searches')).toHaveLength(2);

    await admin.patch(`/api/saved-searches/${id}`, { name: 'Bills' });
    await admin.del(`/api/saved-searches/${id}`);
    expect((await admin.get('/api/saved-searches')).map((s: { name: string }) => s.name)).toEqual(['Unread']);
    expect(await admin.status('POST', '/api/saved-searches', { name: '', query: 'x' })).toBe(400);
  });

  it('keeps reminders with a note, lists them, and marks them done', async () => {
    await deliver(email({ subject: 'Invoice from the printer' }), { from: 'ann@sender.test', to: 'admin@example.com' });
    const { threadId, messageId } = await firstMessage('Invoice from the printer');
    const at = Date.now() + 3 * 86_400_000;
    const { id } = await admin.post(`/api/threads/${threadId}/reminders`, { at, note: 'Chase this invoice', messageId });

    expect(await admin.get('/api/reminders')).toMatchObject([{ id, threadId, messageId, at, note: 'Chase this invoice', subject: 'Invoice from the printer' }]);
    expect(await admin.get(`/api/threads/${threadId}/reminders`)).toHaveLength(1);
    const view = await admin.get('/api/threads?mailbox=all&view=reminders');
    expect(view.threads).toHaveLength(1);
    expect(view.threads[0].reminder).toMatchObject({ id, at, note: 'Chase this invoice' });

    // The mail stays where it is.
    expect((await admin.get('/api/threads?mailbox=all&view=inbox')).threads.some((t: { id: number }) => t.id === threadId)).toBe(true);

    // Other people can't see, change or add reminders on mail they can't open.
    expect(await bob.get('/api/reminders')).toEqual([]);
    expect(await bob.status('PATCH', `/api/reminders/${id}`, { done: true })).toBe(404);
    expect(await bob.status('POST', `/api/threads/${threadId}/reminders`, { at, note: 'x' })).toBeGreaterThanOrEqual(403);

    await admin.patch(`/api/reminders/${id}`, { note: 'Chase it on Friday' });
    expect((await admin.get('/api/reminders'))[0].note).toBe('Chase it on Friday');
    await admin.patch(`/api/reminders/${id}`, { done: true });
    expect(await admin.get('/api/reminders')).toEqual([]);
    expect((await admin.get('/api/threads?mailbox=all&view=reminders')).threads).toHaveLength(0);
  });

  it("attaches a file from another email, also from another inbox, but never from mail you can't open", async () => {
    await deliver(withAttachment('Your invoice'), { from: 'ann@sender.test', to: 'admin@example.com' });
    const files = await admin.get('/api/attachments?q=invoice');
    expect(files).toHaveLength(1);
    expect(files[0]).toMatchObject({ filename: 'invoice-42.pdf', subject: 'Your invoice', from: 'Ann Sender' });
    expect(await admin.get('/api/attachments?q=nothing-like-this')).toEqual([]);
    expect(await bob.get('/api/attachments')).toEqual([]);

    // A second inbox for admin; send from it with the file from the first inbox.
    const box2 = await admin.post('/api/admin/mailboxes', { localPart: 'sales', domainId: adminBox.domainId, displayName: 'Sales', members: [{ userId: (await admin.get('/api/admin/users'))[0].id, canSend: true }] });
    const boxes = await admin.get('/api/mailboxes');
    const sales = boxes.find((b: { address: string }) => b.address.startsWith('sales'));
    expect(sales).toBeTruthy();
    void box2;
    const d = await admin.post('/api/drafts', { mailboxId: sales.id, from: sales.address, to: [{ name: '', address: 'client@else.test' }], subject: 'The invoice you asked for', html: '<p>Here it is.</p>', attachmentIds: [files[0].id] });
    const sent = await admin.post(`/api/drafts/${d.id}/send`, {});
    expect(sent.status).toBe('sent');
    const out = fake.state.resend.emails.at(-1) as { subject: string; attachments?: { filename: string; content: string }[] };
    expect(out.subject).toBe('The invoice you asked for');
    expect(out.attachments?.map((a) => a.filename)).toEqual(['invoice-42.pdf']);
    expect(atob(out.attachments![0].content)).toBe('%PDF-1.4 invoice 42');

    // Bob tries to attach admin's file: it's dropped.
    const [bobBox] = await bob.get('/api/mailboxes');
    const bd = await bob.post('/api/drafts', { mailboxId: bobBox.id, from: bobBox.address, to: [{ name: '', address: 'x@else.test' }], subject: 'Stolen', html: '<p>x</p>', attachmentIds: [files[0].id] });
    await bob.post(`/api/drafts/${bd.id}/send`, {});
    const bobOut = fake.state.resend.emails.at(-1) as { subject: string; attachments?: unknown[] };
    expect(bobOut.subject).toBe('Stolen');
    expect(bobOut.attachments ?? []).toHaveLength(0);
  });
});
