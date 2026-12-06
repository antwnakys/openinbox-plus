import { describe, expect, it } from 'vitest';
import { useFakeApis } from '../helpers/fake';
import { Client, setupInstance } from '../helpers/client';

// Admins choose an inbox's colour (its menu dot and All inboxes tag) when creating it, and change it later.
describe('inbox colours', () => {
  it('are set on create, changed, reset to automatic, validated, and visible to members', async () => {
    useFakeApis();
    const admin = new Client();
    await setupInstance(admin);
    const [adminBox] = await admin.get('/api/admin/mailboxes');
    const [me] = await admin.get('/api/admin/users');

    const { id } = await admin.post('/api/admin/mailboxes', { localPart: 'support', domainId: adminBox.domainId, members: [{ userId: me.id, canSend: true }], color: 'teal' });
    const color = async () => ((await admin.get('/api/mailboxes')) as { id: number; color: string | null }[]).find((m) => m.id === id)!.color;
    expect(await color()).toBe('teal');
    expect(((await admin.get('/api/admin/mailboxes')) as { id: number; color: string | null }[]).find((m) => m.id === id)!.color).toBe('teal');

    await admin.patch(`/api/admin/mailboxes/${id}`, { color: 'pink' });
    expect(await color()).toBe('pink');
    // Saving other settings keeps the colour.
    await admin.patch(`/api/admin/mailboxes/${id}`, { displayName: 'Support' });
    expect(await color()).toBe('pink');
    // null = back to automatic.
    await admin.patch(`/api/admin/mailboxes/${id}`, { color: null });
    expect(await color()).toBeNull();

    expect(await admin.status('PATCH', `/api/admin/mailboxes/${id}`, { color: 'neon' })).toBe(400);
    expect(await admin.status('POST', '/api/admin/mailboxes', { localPart: 'x', domainId: adminBox.domainId, color: 'neon' })).toBe(400);
    // Without a colour, an inbox stays automatic.
    expect(((await admin.get('/api/admin/mailboxes')) as { address: string; color: string | null }[]).find((m) => m.address === 'admin@example.com')!.color).toBeNull();
  });
});
