import { beforeEach, describe, expect, it } from 'vitest';
import { env } from 'cloudflare:test';
import { useFakeApis } from '../helpers/fake';
import { Client, deliver, email, setupInstance } from '../helpers/client';
import { checkWaiting, sendWeeklyReport, weeklyReportDue } from '../../src/worker/services/notices';
import { loadSettings } from '../../src/worker/db/settings';

describe('waiting alerts, weekly report, unified count and folders inside folders', () => {
  let admin: Client;
  let bob: Client;
  let adminBox: { id: number; domainId: number };
  let support: { id: number };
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
    const adminId = users.find((u: { email: string }) => u.email === 'admin@example.com').id;
    bobId = users.find((u: { email: string }) => u.email === 'bob@example.com').id;
    await admin.post('/api/admin/mailboxes', { localPart: 'support', domainId: adminBox.domainId, displayName: 'Support', kind: 'shared', members: [{ userId: adminId, canSend: true }, { userId: bobId, canSend: true }] });
    support = (await admin.get('/api/mailboxes')).find((b: { address: string }) => b.address.startsWith('support'));
  });

  const intercomSubjects = async (who: Client) => (await who.get('/api/threads?mailbox=all&view=intercom')).threads.map((t: { subject: string }) => t.subject);

  it('alerts once when a customer waits too long, to the assignee if there is one', async () => {
    await admin.patch(`/api/admin/mailboxes/${support.id}`, { alertAfterHours: 2 });
    expect((await admin.get(`/api/admin/mailboxes/${support.id}`)).alertAfterHours).toBe(2);
    await deliver(email({ to: 'support@example.com', subject: 'Help, order missing' }), { from: 'ann@sender.test', to: 'support@example.com' });
    await deliver(email({ to: 'support@example.com', subject: 'Assigned to Bob' }), { from: 'zed@sender.test', to: 'support@example.com' });
    const threads = (await admin.get(`/api/threads?mailbox=${support.id}&view=inbox`)).threads;
    const assigned = threads.find((t: { subject: string }) => t.subject === 'Assigned to Bob');
    await admin.post('/api/threads/actions', { threadIds: [assigned.id], action: 'assign', userId: bobId });
    // Not yet: nothing waited 2 hours.
    const settings = await loadSettings(env.DB, true);
    expect(await checkWaiting(env, settings)).toBe(0);
    // Three hours later.
    const later = Date.now() + 3 * 3_600_000;
    expect(await checkWaiting(env, settings, later)).toBe(2);
    expect(await checkWaiting(env, settings, later + 60_000)).toBe(0); // only once
    const adminSees = await intercomSubjects(admin);
    const bobSees = await intercomSubjects(bob);
    expect(adminSees.some((s: string) => s.startsWith('Waiting') && s.includes('Help, order missing'))).toBe(true);
    expect(adminSees.some((s: string) => s.includes('Assigned to Bob'))).toBe(false);
    expect(bobSees.some((s: string) => s.includes('Assigned to Bob'))).toBe(true);
    expect(bobSees.some((s: string) => s.includes('Help, order missing'))).toBe(true);
    // Inboxes without alerts stay quiet.
    await deliver(email({ subject: 'Personal' }), { from: 'ann@sender.test', to: 'admin@example.com' });
    expect(await checkWaiting(env, settings, later + 4 * 3_600_000)).toBe(0);
  });

  it('sends the weekly report to admins on Monday mornings, once', async () => {
    await deliver(email({ to: 'support@example.com', subject: 'Question' }), { from: 'ann@sender.test', to: 'support@example.com' });
    const monday = Date.UTC(2026, 10, 23, 6, 30); // Mon 23 Nov 2026, 06:30 UTC
    let settings = await loadSettings(env.DB, true);
    expect(await weeklyReportDue(settings, monday)).toBe(true);
    expect(await weeklyReportDue(settings, Date.UTC(2026, 10, 24, 6, 30))).toBe(false); // Tuesday
    expect(await sendWeeklyReport(env, settings, monday)).toBe(1); // admin only (Bob is a member)
    settings = await loadSettings(env.DB, true);
    expect(await weeklyReportDue(settings, monday + 3_600_000)).toBe(false);
    expect((await intercomSubjects(admin)).some((s: string) => s.startsWith('Weekly report'))).toBe(true);
    expect((await intercomSubjects(bob)).some((s: string) => s.startsWith('Weekly report'))).toBe(false);
    // Off in settings.
    await admin.patch('/api/admin/settings', { weeklyReport: 'off' });
    expect(await weeklyReportDue(await loadSettings(env.DB, true), Date.UTC(2026, 10, 30, 7))).toBe(false);
    expect(await bob.status('POST', '/api/admin/reports/send')).toBe(403);
  });

  it('counts each email once in the Unified inbox', async () => {
    const me = (await admin.get('/api/admin/users')).find((u: { email: string }) => u.email === 'admin@example.com').id;
    await admin.post('/api/admin/mailboxes', { localPart: 'sales', domainId: adminBox.domainId, displayName: 'Sales', members: [{ userId: me, canSend: true }] });
    const raw = email({ to: 'admin@example.com, sales@example.com', subject: 'Same email twice' });
    await deliver(raw, { from: 'ann@sender.test', to: 'admin@example.com' });
    await deliver(raw, { from: 'ann@sender.test', to: 'sales@example.com' });
    await deliver(email({ subject: 'Another' }), { from: 'ann@sender.test', to: 'admin@example.com' });
    expect((await admin.get('/api/unread-duplicates')).inbox).toBe(1);
    expect((await bob.get('/api/unread-duplicates')).inbox).toBe(0);
  });

  it('nests folders inside folders, without loops', async () => {
    const { id: clients } = await admin.post(`/api/mailboxes/${support.id}/labels`, { name: 'Clients', color: 'blue', kind: 'folder' });
    const { id: acme } = await admin.post(`/api/mailboxes/${support.id}/labels`, { name: 'Acme', color: 'green', kind: 'folder', parentId: clients });
    const labels = (await admin.get('/api/mailboxes')).find((b: { id: number }) => b.id === support.id).labels;
    expect(labels.find((l: { id: number }) => l.id === acme).parentId).toBe(clients);
    expect(await admin.status('PATCH', `/api/labels/${clients}`, { name: 'Clients', color: 'blue', parentId: acme })).toBe(400);
    expect(await admin.status('POST', `/api/mailboxes/${support.id}/labels`, { name: 'Tag', color: 'red', parentId: clients })).toBe(400);
    // Deleting the parent keeps the child, at the top.
    await admin.del(`/api/labels/${clients}`);
    expect((await admin.get('/api/mailboxes')).find((b: { id: number }) => b.id === support.id).labels.find((l: { id: number }) => l.id === acme).parentId).toBeNull();
  });
});
