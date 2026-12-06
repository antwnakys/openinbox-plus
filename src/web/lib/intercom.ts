// Intercom (internal mail between users of this server) is available everywhere, including the
// "Antonis Mail" iPhone app. (Until Nov 12, 2026 the app hid it; he asked for it there too.)

// Unread threads in a mailbox's Inbox. The Inbox includes received Intercom.
export function inboxUnread(m: { unread: Record<string, number> }): number {
  return m.unread.inbox ?? 0;
}
