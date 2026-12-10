import { beforeEach, describe, expect, it } from 'vitest';
import { useFakeApis } from '../helpers/fake';
import { Client, deliver, email, setupInstance } from '../helpers/client';

describe('linked conversations, personal labels and custom fields', () => {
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
    [adminBox] = await admin.get('/api/admin/mailboxes');
    const created = await admin.post('/api/admin/users', { name: 'Bob', role: 'member', newMailbox: { localPart: 'bob', domainId: adminBox.domainId } });
    bob = new Client();
    await bob.init();
    await bob.post('/api/auth/login', { email: 'bob@example.com', password: created.password });
    await bob.post('/api/account/password', { next: 'bobs new password 1' });
    const users = await admin.get('/api/admin/users');
    adminId = users.find((u: { email: string }) => u.email === 'admin@example.com').id;
    bobId = users.find((u: { email: string }) => u.email === 'bob@example.com').id;
    // A shared inbox for both of them.
    await admin.post('/api/admin/mailboxes', { localPart: 'support', domainId: adminBox.domainId, displayName: 'Support', kind: 'shared', members: [{ userId: adminId, canSend: true }, { userId: bobId, canSend: true }] });
    shared = (await admin.get('/api/mailboxes')).find((b: { address: string }) => b.address.startsWith('support'));
  });

  async function threadIn(to: string, subject: string, who: Client = admin) {
    await deliver(email({ to, subject }), { from: 'ann@sender.test', to });
    const { threads } = await who.get('/api/threads?mailbox=all&view=inbox');
    return threads.find((t: { subject: string }) => t.subject === subject).id as number;
  }

  it('links conversations both ways, hides links to mail the viewer cannot open, and unlinks', async () => {
    const invoice = await threadIn('support@example.com', 'Invoice 77');
    const shipping = await threadIn('support@example.com', 'Your parcel has shipped');
    const privateOne = await threadIn('admin@example.com', 'Admin only: refund approved');

    await admin.post(`/api/threads/${invoice}/links`, { threadId: shipping });
    await admin.post(`/api/threads/${invoice}/links`, { threadId: privateOne });
    await admin.post(`/api/threads/${shipping}/links`, { threadId: invoice }); // same pair again: no duplicate
    expect((await admin.get(`/api/threads/${invoice}/links`)).map((t: { subject: string }) => t.subject).sort()).toEqual(['Admin only: refund approved', 'Your parcel has shipped']);
    expect((await admin.get(`/api/threads/${shipping}/links`)).map((t: { id: number }) => t.id)).toEqual([invoice]);

    // Bob shares Support but not admin's own inbox: he sees the shipping link only.
    expect((await bob.get(`/api/threads/${invoice}/links`)).map((t: { id: number }) => t.id)).toEqual([shipping]);
    // And he can't link to (or from) mail he can't open.
    expect(await bob.status('POST', `/api/threads/${invoice}/links`, { threadId: privateOne })).toBeGreaterThanOrEqual(403);
    expect(await admin.status('POST', `/api/threads/${invoice}/links`, { threadId: invoice })).toBe(400);

    await admin.del(`/api/threads/${shipping}/links/${invoice}`);
    expect((await admin.get(`/api/threads/${invoice}/links`)).map((t: { id: number }) => t.id)).toEqual([privateOne]);
  });

  it('keeps personal labels to their owner, even on a shared inbox', async () => {
    const t = await threadIn('support@example.com', 'Customer asks about pricing');
    const { id: mine } = await admin.post(`/api/mailboxes/${shared.id}/labels`, { name: 'My follow-ups', color: 'blue', personal: true });
    const { id: team } = await admin.post(`/api/mailboxes/${shared.id}/labels`, { name: 'Sales', color: 'green' });
    await admin.post('/api/threads/actions', { threadIds: [t], action: 'label', labelId: mine });
    await admin.post('/api/threads/actions', { threadIds: [t], action: 'label', labelId: team });

    const adminSupport = (await admin.get('/api/mailboxes')).find((b: { id: number }) => b.id === shared.id);
    expect(adminSupport.labels.map((l: { name: string; personal: boolean }) => [l.name, l.personal])).toEqual([['My follow-ups', true], ['Sales', false]]);
    const bobSupport = (await bob.get('/api/mailboxes')).find((b: { id: number }) => b.id === shared.id);
    expect(bobSupport.labels.map((l: { name: string }) => l.name)).toEqual(['Sales']);

    // Bob's lists, thread view and search never show admin's personal label.
    const bobList = (await bob.get('/api/threads?mailbox=all&view=inbox')).threads.find((x: { id: number }) => x.id === t);
    expect(bobList.labels).toEqual([team]);
    expect((await bob.get(`/api/threads/${t}`)).thread.labels).toEqual([team]);
    expect((await bob.get(`/api/search?mailbox=all&q=${encodeURIComponent('label:"My follow-ups"')}`)).threads).toHaveLength(0);
    expect((await admin.get(`/api/search?mailbox=all&q=${encodeURIComponent('label:"My follow-ups"')}`)).threads.map((x: { id: number }) => x.id)).toEqual([t]);
    // -label: leaves labeled mail out, and someone else's personal label doesn't hide it for Bob.
    const ids = (r: { threads: { id: number }[] }) => r.threads.map((x) => x.id);
    expect(ids(await admin.get(`/api/search?mailbox=all&q=${encodeURIComponent('pricing')}`))).toContain(t);
    expect(ids(await admin.get(`/api/search?mailbox=all&q=${encodeURIComponent('pricing -label:Sales')}`))).not.toContain(t);
    expect(ids(await admin.get(`/api/search?mailbox=all&q=${encodeURIComponent('pricing -label:"My follow-ups"')}`))).not.toContain(t);
    expect(ids(await bob.get(`/api/search?mailbox=all&q=${encodeURIComponent('pricing -label:"My follow-ups"')}`))).toContain(t);
    // ...and he can't list by it, use it, rename it or delete it.
    expect(await bob.status('GET', `/api/threads?mailbox=all&view=label&label=${mine}`)).toBe(404);
    expect(await bob.status('POST', '/api/threads/actions', { threadIds: [t], action: 'unlabel', labelId: mine })).toBe(404);
    expect(await bob.status('PATCH', `/api/labels/${mine}`, { name: 'Hacked', color: 'red' })).toBe(404);
    expect(await bob.status('DELETE', `/api/labels/${mine}`)).toBe(404);
    expect((await admin.get(`/api/threads/${t}`)).thread.labels.sort()).toEqual([mine, team].sort());
  });

  it('defines custom fields per inbox, sets values on conversations and finds them', async () => {
    const t1 = await threadIn('support@example.com', 'Ticket: login broken');
    const t2 = await threadIn('support@example.com', 'Ticket: refund');
    const { id: status } = await admin.post(`/api/mailboxes/${shared.id}/fields`, { name: 'Status', kind: 'select', options: ['New', 'Waiting', 'Done'] });
    const { id: ref } = await admin.post(`/api/mailboxes/${shared.id}/fields`, { name: 'Ref', kind: 'text' });
    expect(await admin.status('POST', `/api/mailboxes/${shared.id}/fields`, { name: 'Empty list', kind: 'select', options: [] })).toBe(400);
    expect(await admin.status('POST', `/api/mailboxes/${shared.id}/fields`, { name: 'status', kind: 'text' })).toBe(400);

    const box = (await bob.get('/api/mailboxes')).find((b: { id: number }) => b.id === shared.id);
    expect(box.fields.map((f: { name: string; kind: string; options: string[] }) => [f.name, f.kind, f.options])).toEqual([
      ['Status', 'select', ['New', 'Waiting', 'Done']],
      ['Ref', 'text', []],
    ]);

    await bob.put(`/api/threads/${t1}/fields/${status}`, { value: 'Waiting' });
    await bob.put(`/api/threads/${t1}/fields/${ref}`, { value: 'CASE-1234' });
    await admin.put(`/api/threads/${t2}/fields/${status}`, { value: 'Done' });
    expect(await admin.status('PUT', `/api/threads/${t2}/fields/${status}`, { value: 'Not a choice' })).toBe(400);
    expect((await admin.get(`/api/threads/${t1}/fields`)).sort((a: { fieldId: number }, b: { fieldId: number }) => a.fieldId - b.fieldId)).toEqual(
      [
        { fieldId: status, value: 'Waiting' },
        { fieldId: ref, value: 'CASE-1234' },
      ].sort((a, b) => a.fieldId - b.fieldId),
    );

    const find = async (q: string) => (await admin.get(`/api/search?mailbox=all&q=${encodeURIComponent(q)}`)).threads.map((x: { id: number }) => x.id);
    expect(await find('field:Status=waiting')).toEqual([t1]);
    expect(await find('field:Ref=CASE-1234')).toEqual([t1]);
    expect(await find('field:Status=Done')).toEqual([t2]);

    // Clearing a value, and a field from another inbox can't be set here.
    await admin.put(`/api/threads/${t1}/fields/${ref}`, { value: '' });
    expect((await admin.get(`/api/threads/${t1}/fields`)).map((f: { fieldId: number }) => f.fieldId)).toEqual([status]);
    const { id: other } = await admin.post(`/api/mailboxes/${adminBox.id}/fields`, { name: 'Private note', kind: 'text' });
    expect(await admin.status('PUT', `/api/threads/${t1}/fields/${other}`, { value: 'x' })).toBe(404);
    // Bob can't see or change admin's own inbox's fields.
    expect(await bob.status('PUT', `/api/fields/${other}`, { name: 'Mine', kind: 'text' })).toBeGreaterThanOrEqual(403);

    // Deleting a field removes its values.
    await admin.del(`/api/fields/${status}`);
    expect(await admin.get(`/api/threads/${t1}/fields`)).toEqual([]);
  });
});
