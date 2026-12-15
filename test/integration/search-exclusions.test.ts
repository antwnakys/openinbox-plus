// Searches with only exclusions ("-newsletter", "-from:shop.test") show everything except those.
import { beforeEach, describe, expect, it } from 'vitest';
import { useFakeApis } from '../helpers/fake';
import { Client, deliver, email, setupInstance } from '../helpers/client';

describe('exclusion-only search', () => {
  let admin: Client;
  const subjects = async (q: string) =>
    ((await admin.get(`/api/search?mailbox=all&q=${encodeURIComponent(q)}`)).threads as { subject: string }[]).map((t) => t.subject).sort();

  beforeEach(async () => {
    useFakeApis();
    admin = new Client();
    await setupInstance(admin);
    await deliver(email({ from: 'Shop <news@shop.test>', subject: 'Weekly newsletter', messageId: 'n1@shop.test' }), { from: 'news@shop.test', to: 'admin@example.com' });
    await deliver(email({ from: 'Ann <ann@ann.test>', subject: 'Invoice 42', messageId: 'i1@ann.test' }), { from: 'ann@ann.test', to: 'admin@example.com' });
    await deliver(email({ from: 'Bob <bob@bob.test>', subject: 'Lunch on Friday', messageId: 'l1@bob.test' }), { from: 'bob@bob.test', to: 'admin@example.com' });
  });

  it('leaves out a word on its own', async () => {
    expect(await subjects('-newsletter')).toEqual(['Invoice 42', 'Lunch on Friday']);
  });

  it('leaves out senders, subjects and phrases, combined', async () => {
    expect(await subjects('-from:shop.test')).toEqual(['Invoice 42', 'Lunch on Friday']);
    expect(await subjects('-subject:invoice -from:bob.test')).toEqual(['Weekly newsletter']);
    expect(await subjects('-"Lunch on Friday"')).toEqual(['Invoice 42', 'Weekly newsletter']);
  });

  it('works with other filters and treats FTS syntax in the input as text', async () => {
    expect(await subjects('-newsletter in:inbox')).toEqual(['Invoice 42', 'Lunch on Friday']);
    expect(await subjects('-newsletter in:trash')).toEqual([]);
    expect(await subjects('-"a OR b" -NEAR')).toEqual(['Invoice 42', 'Lunch on Friday', 'Weekly newsletter']);
  });
});
