import { beforeEach, describe, expect, it } from 'vitest';
import { useFakeApis } from '../helpers/fake';
import { Client, deliver, email, setupInstance } from '../helpers/client';

describe('the same email in several inboxes shows once', () => {
  let admin: Client;
  let bob: Client;
  let adminBox: { id: number; domainId: number };
  let sales: { id: number };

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
    const users = await admin.get('/api/admin/users');
    const adminId = users.find((u: { email: string }) => u.email === 'admin@example.com').id;
    const bobId = users.find((u: { email: string }) => u.email === 'bob@example.com').id;
    await admin.post('/api/admin/mailboxes', { localPart: 'sales', domainId: adminBox.domainId, displayName: 'Sales', kind: 'shared', members: [{ userId: adminId, canSend: true }, { userId: bobId, canSend: true }] });
    sales = (await admin.get('/api/mailboxes')).find((b: { address: string }) => b.address.startsWith('sales'));
  });

  it('groups copies in All inboxes and search, acts on every copy, and shows Also in', async () => {
    const raw = email({ to: 'admin@example.com, sales@example.com', subject: 'Partnership proposal', messageId: 'deal1@partner.test', body: 'We would like to work with you.' });
    await deliver(raw, { from: 'ann@sender.test', to: 'admin@example.com' });
    await deliver(raw, { from: 'ann@sender.test', to: 'sales@example.com' });
    await deliver(email({ subject: 'Something else' }), { from: 'ann@sender.test', to: 'admin@example.com' });

    const all = (await admin.get('/api/threads?mailbox=all&view=inbox')).threads;
    const rows = all.filter((t: { subject: string }) => t.subject === 'Partnership proposal');
    expect(rows).toHaveLength(1);
    expect(rows[0].copies).toHaveLength(1);
    expect(new Set([rows[0].mailboxId, rows[0].copies[0].mailboxId])).toEqual(new Set([adminBox.id, sales.id]));
    // One inbox on its own still lists its own copy, without grouping.
    expect((await admin.get(`/api/threads?mailbox=${sales.id}&view=inbox`)).threads.filter((t: { subject: string }) => t.subject === 'Partnership proposal')[0].copies).toBeUndefined();
    // Search groups too.
    expect((await admin.get(`/api/search?mailbox=all&q=${encodeURIComponent('partnership')}`)).threads).toHaveLength(1);

    // The conversation knows its copies.
    const detail = await admin.get(`/api/threads/${rows[0].id}`);
    expect(detail.copies).toEqual([{ id: rows[0].copies[0].id, mailboxId: rows[0].copies[0].mailboxId }]);

    // Bob only has Sales: no grouping, no Also in (he can't see admin's copy).
    const bobRows = (await bob.get('/api/threads?mailbox=all&view=inbox')).threads.filter((t: { subject: string }) => t.subject === 'Partnership proposal');
    expect(bobRows).toHaveLength(1);
    expect(bobRows[0].copies).toBeUndefined();
    expect((await bob.get(`/api/threads/${bobRows[0].id}`)).copies).toEqual([]);

    // Archiving both copies (what the app does for a grouped row) empties both inboxes.
    await admin.post('/api/threads/actions', { threadIds: [rows[0].id, rows[0].copies[0].id], action: 'archive' });
    expect((await admin.get('/api/threads?mailbox=all&view=inbox')).threads.some((t: { subject: string }) => t.subject === 'Partnership proposal')).toBe(false);
  });
});
