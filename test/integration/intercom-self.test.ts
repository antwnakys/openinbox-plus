import { describe, expect, it } from 'vitest';
import { useFakeApis } from '../helpers/fake';
import { Client, setupInstance } from '../helpers/client';

type Thread = { id: number; mailboxId: number; subject: string; messageCount: number; unreadCount: number };

// One person with two inboxes (admin@ and personal@): each inbox has its own Intercom folder with
// the Intercom it received and the Intercom it sent, and the unread count matches the list.
describe('per-inbox Intercom folders', () => {
  it('shows sent and received Intercom in each inbox, with matching unread counts', async () => {
    useFakeApis();
    const admin = new Client();
    await setupInstance(admin);
    const [adminBox] = await admin.get('/api/admin/mailboxes');
    const [me] = await admin.get('/api/admin/users');
    const personal = await admin.post('/api/admin/mailboxes', { localPart: 'personal', domainId: adminBox.domainId, members: [{ userId: me.id, canSend: true }] });

    const send = async (mailboxId: number, from: string, to: string, subject: string) => {
      const d = await admin.post('/api/drafts', { mailboxId, from, to: [{ name: '', address: to }], subject, html: '<p>Hi</p>', intercom: true });
      expect(await admin.post(`/api/drafts/${d.id}/send`, {})).toEqual({ status: 'sent' });
    };
    await send(personal.id, 'personal@example.com', 'admin@example.com', 'From personal');
    await send(adminBox.id, 'admin@example.com', 'personal@example.com', 'From admin');

    const folder = async (mailbox: number | 'all') => ((await admin.get(`/api/threads?mailbox=${mailbox}&view=intercom`)).threads as Thread[]).map((t) => t.subject).sort();
    // personal@: sent "From personal", received "From admin". admin@: the other way round.
    expect(await folder(personal.id)).toEqual(['From admin', 'From personal']);
    expect(await folder(adminBox.id)).toEqual(['From admin', 'From personal']);
    expect(await folder('all')).toHaveLength(4);
    // Received Intercom also shows in the (unified) Inbox: one per inbox here.
    expect((await admin.get('/api/threads?mailbox=all&view=inbox')).threads).toHaveLength(2);
    expect((await admin.get('/api/threads?mailbox=all&view=inbox&intercom=0')).threads).toHaveLength(0);

    // The sidebar count equals the unread threads the Intercom folder lists.
    const boxes = (await admin.get('/api/mailboxes')) as { id: number; unread: Record<string, number> }[];
    for (const b of boxes) {
      const unreadListed = ((await admin.get(`/api/threads?mailbox=${b.id}&view=intercom`)).threads as Thread[]).filter((t) => t.unreadCount > 0).length;
      expect(b.unread.intercom ?? 0).toBe(unreadListed);
      expect(unreadListed).toBe(1);
    }

    // Every inbox of the server is in the Intercom directory, not only people's sign-in addresses.
    const dir = (await admin.get('/api/intercom/directory')) as { address: string }[];
    expect(dir.map((d) => d.address).sort()).toEqual(['admin@example.com', 'personal@example.com']);
  });
});
