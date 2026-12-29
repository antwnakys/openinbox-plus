// OpenInbox Plus: the Inbox API (from upstream) follows the same per-person rules as the web app on
// shared inboxes: someone else's personal label stays theirs, and read state is per person.
import { beforeEach, describe, expect, it } from 'vitest';
import { createExecutionContext, env, waitOnExecutionContext } from 'cloudflare:test';
import worker from '../../src/worker/index';
import { useFakeApis } from '../helpers/fake';
import { Client, deliver, email, ORIGIN, setupInstance } from '../helpers/client';

async function call(key: string, method: string, path: string, body?: unknown) {
  const h = new Headers({ Authorization: `Bearer ${key}` });
  if (body !== undefined) h.set('Content-Type', 'application/json');
  const ctx = createExecutionContext();
  const res = await worker.fetch(new Request(ORIGIN + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) }), env, ctx);
  await waitOnExecutionContext(ctx);
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

describe('Inbox API on shared inboxes', () => {
  let admin: Client;
  let bob: Client;
  let bobKey: string;
  let shared: { id: number };
  let thread: number;
  let adminsLabel: number;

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
    const id = (e: string) => users.find((u: { email: string }) => u.email === e).id;
    await admin.post('/api/admin/mailboxes', { localPart: 'support', domainId: adminBox.domainId, displayName: 'Support', kind: 'shared', members: [{ userId: id('admin@example.com'), canSend: true }, { userId: id('bob@example.com'), canSend: true }] });
    shared = (await admin.get('/api/mailboxes')).find((b: { address: string }) => b.address.startsWith('support'));
    await deliver(email({ to: 'support@example.com', subject: 'Pricing question' }), { from: 'ann@sender.test', to: 'support@example.com' });
    thread = (await admin.get(`/api/threads?mailbox=${shared.id}&view=inbox`)).threads[0].id;
    adminsLabel = (await admin.post(`/api/mailboxes/${shared.id}/labels`, { name: 'My follow-ups', color: 'blue', personal: true })).id;
    await admin.post('/api/threads/actions', { threadIds: [thread], action: 'label', labelId: adminsLabel });
    bobKey = (await bob.post('/api/account/api-keys', { password: 'bobs new password 1', name: 'script', scopes: ['read', 'modify'] })).key;
  });

  it("never shows or applies someone else's personal label", async () => {
    expect((await call(bobKey, 'GET', `/api/v1/threads/${thread}`)).body.thread.labels).toEqual([]);
    const found = (await call(bobKey, 'GET', '/api/v1/search?q=pricing')).body.threads;
    expect(found.map((t: { labels: number[] }) => t.labels)).toEqual([[]]);
    const res = await call(bobKey, 'POST', '/api/v1/threads/actions', { threadIds: [thread], action: 'unlabel', labelId: adminsLabel });
    expect(res.status).toBe(404);
    expect((await admin.get(`/api/threads/${thread}`)).thread.labels).toEqual([adminsLabel]);
  });

  it('marks read for the key owner only', async () => {
    expect((await call(bobKey, 'POST', '/api/v1/threads/actions', { threadIds: [thread], action: 'read' })).status).toBe(200);
    const unread = async (c: Client) => (await c.get(`/api/threads?mailbox=${shared.id}&view=inbox`)).threads[0].unreadCount;
    expect(await unread(bob)).toBe(0);
    expect(await unread(admin)).toBeGreaterThan(0);
  });
});
