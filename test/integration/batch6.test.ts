import { beforeEach, describe, expect, it } from 'vitest';
import { useFakeApis } from '../helpers/fake';
import { Client, deliver, email, setupInstance } from '../helpers/client';

describe('custom folders', () => {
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
    const members = (await admin.get('/api/admin/users')).map((u: { id: number }) => ({ userId: u.id, canSend: true }));
    await admin.post('/api/admin/mailboxes', { localPart: 'support', domainId: adminBox.domainId, displayName: 'Support', kind: 'shared', members });
    shared = (await admin.get('/api/mailboxes')).find((b: { address: string }) => b.address.startsWith('support'));
  });

  async function thread(subject: string) {
    await deliver(email({ to: 'support@example.com', subject }), { from: 'ann@sender.test', to: 'support@example.com' });
    const { threads } = await admin.get(`/api/threads?mailbox=${shared.id}&view=allmail`);
    return threads.find((t: { subject: string }) => t.subject === subject).id as number;
  }
  const inFolder = async (who: Client, id: number) => (await who.get(`/api/threads?mailbox=all&view=label&label=${id}`)).threads.map((t: { subject: string }) => t.subject);
  const inbox = async (who: Client) => (await who.get(`/api/threads?mailbox=${shared.id}&view=inbox`)).threads.map((t: { subject: string }) => t.subject);

  it('moves conversations into one folder at a time, out of the Inbox, and back', async () => {
    const t = await thread('Invoice March');
    const { id: invoices } = await admin.post(`/api/mailboxes/${shared.id}/labels`, { name: 'Invoices', color: 'green', kind: 'folder' });
    const { id: done } = await admin.post(`/api/mailboxes/${shared.id}/labels`, { name: 'Done', color: 'slate', kind: 'folder' });
    const { id: tag } = await admin.post(`/api/mailboxes/${shared.id}/labels`, { name: 'Important', color: 'red' });
    const box = (await admin.get('/api/mailboxes')).find((b: { id: number }) => b.id === shared.id);
    expect(box.labels.map((l: { name: string; kind: string }) => [l.name, l.kind])).toEqual([['Done', 'folder'], ['Important', 'label'], ['Invoices', 'folder']]);

    await admin.post('/api/threads/actions', { threadIds: [t], action: 'label', labelId: tag });
    await admin.post('/api/threads/actions', { threadIds: [t], action: 'move', labelId: invoices });
    expect(await inbox(admin)).not.toContain('Invoice March');
    expect(await inFolder(admin, invoices)).toEqual(['Invoice March']);
    // A public folder: Bob sees it there too.
    expect(await inFolder(bob, invoices)).toEqual(['Invoice March']);

    // Moving to another folder leaves the first one; labels stay.
    await admin.post('/api/threads/actions', { threadIds: [t], action: 'move', labelId: done });
    expect(await inFolder(admin, invoices)).toEqual([]);
    expect(await inFolder(admin, done)).toEqual(['Invoice March']);
    expect((await admin.get(`/api/threads/${t}`)).thread.labels.sort()).toEqual([done, tag].sort());
    expect((await admin.get(`/api/search?mailbox=all&q=${encodeURIComponent('in:done')}`)).threads.map((x: { id: number }) => x.id)).toEqual([t]);

    // Back to the Inbox: out of the folder.
    await admin.post('/api/threads/actions', { threadIds: [t], action: 'inbox' });
    expect(await inbox(admin)).toContain('Invoice March');
    expect(await inFolder(admin, done)).toEqual([]);

    // A label isn't a folder.
    expect(await admin.status('POST', '/api/threads/actions', { threadIds: [t], action: 'move', labelId: tag })).toBe(400);
  });

  it('keeps private folders private', async () => {
    const t = await thread('Personal follow-up');
    const { id: mine } = await admin.post(`/api/mailboxes/${shared.id}/labels`, { name: 'My stuff', color: 'blue', kind: 'folder', personal: true });
    await admin.post('/api/threads/actions', { threadIds: [t], action: 'move', labelId: mine });
    expect(await inFolder(admin, mine)).toEqual(['Personal follow-up']);
    expect((await bob.get('/api/mailboxes')).find((b: { id: number }) => b.id === shared.id).labels).toEqual([]);
    expect(await bob.status('GET', `/api/threads?mailbox=all&view=label&label=${mine}`)).toBe(404);
    expect(await bob.status('POST', '/api/threads/actions', { threadIds: [t], action: 'move', labelId: mine })).toBe(404);
    expect((await bob.get(`/api/search?mailbox=all&q=${encodeURIComponent('in:"My stuff"')}`)).threads).toHaveLength(0);
    // The move isn't in the shared history either.
    expect(JSON.stringify(await bob.get(`/api/threads/${t}/history`))).not.toContain('My stuff');
  });
});
