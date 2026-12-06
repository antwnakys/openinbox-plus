import { describe, expect, it } from 'vitest';
import { useFakeApis } from '../helpers/fake';
import { Client, deliver, email, setupInstance } from '../helpers/client';

type Thread = { mailboxId: number; subject: string };

// "All inboxes" (mailbox=all): every view combines all the inboxes the user can open.
describe('All inboxes combines every inbox in every view', () => {
  it('lists mail of all inboxes in Unified inbox, Starred, Sent, Archive, All mail, Spam and Trash', async () => {
    useFakeApis();
    const admin = new Client();
    await setupInstance(admin);
    const [adminBox] = await admin.get('/api/admin/mailboxes');
    const [me] = await admin.get('/api/admin/users');
    const jobs = await admin.post('/api/admin/mailboxes', { localPart: 'jobs', domainId: adminBox.domainId, members: [{ userId: me.id, canSend: true }] });
    const support = await admin.post('/api/admin/mailboxes', { localPart: 'support', domainId: adminBox.domainId, members: [{ userId: me.id, canSend: true }] });

    for (const to of ['admin', 'jobs', 'support']) {
      await deliver(email({ subject: `Inbox ${to}`, messageId: `in-${to}@s.test` }), { from: 'ann@sender.test', to: `${to}@example.com` });
      await deliver(email({ subject: `Other ${to}`, messageId: `ot-${to}@s.test` }), { from: 'ann@sender.test', to: `${to}@example.com` });
    }
    const subjects = async (view: string) => ((await admin.get(`/api/threads?mailbox=all&view=${view}`)).threads as Thread[]).map((t) => t.subject).sort();
    expect(await subjects('inbox')).toEqual(['Inbox admin', 'Inbox jobs', 'Inbox support', 'Other admin', 'Other jobs', 'Other support']);

    // Move one "Other" thread per inbox to Archive, star one, trash one, spam one, so every view has
    // threads from more than one inbox.
    const all = (await admin.get('/api/threads?mailbox=all&view=inbox')).threads as (Thread & { id: number })[];
    const id = (s: string) => all.find((t) => t.subject === s)!.id;
    await admin.post('/api/threads/actions', { threadIds: [id('Other admin'), id('Other jobs')], action: 'archive' });
    await admin.post('/api/threads/actions', { threadIds: [id('Inbox admin'), id('Inbox support')], action: 'star' });
    await admin.post('/api/threads/actions', { threadIds: [id('Other support')], action: 'trash' });
    await admin.post('/api/threads/actions', { threadIds: [id('Inbox jobs')], action: 'spam' });

    expect(await subjects('archive')).toEqual(['Other admin', 'Other jobs']);
    expect(await subjects('starred')).toEqual(['Inbox admin', 'Inbox support']);
    expect(await subjects('trash')).toEqual(['Other support']);
    expect(await subjects('spam')).toEqual(['Inbox jobs']);
    expect(await subjects('allmail')).toEqual(['Inbox admin', 'Inbox support', 'Other admin', 'Other jobs']);

    // Sent and Drafts across inboxes (sending needs a provider; Intercom doesn't).
    for (const [box, from] of [[jobs.id, 'jobs@example.com'], [support.id, 'support@example.com']] as const) {
      const d = await admin.post('/api/drafts', { mailboxId: box, from, to: [{ name: '', address: 'admin@example.com' }], subject: `Sent ${from}`, html: '<p>x</p>', intercom: true });
      await admin.post(`/api/drafts/${d.id}/send`, {});
      await admin.post('/api/drafts', { mailboxId: box, from, to: [], subject: `Draft ${from}`, html: '<p>x</p>' });
    }
    expect(await subjects('sent')).toEqual(['Sent jobs@example.com', 'Sent support@example.com']);
    expect(await subjects('drafts')).toEqual(['Draft jobs@example.com', 'Draft support@example.com']);
  });
});
