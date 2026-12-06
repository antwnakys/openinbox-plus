// Composer state and helpers that don't need the rich text editor, so the mail list can load without
// it. The editor itself (Composer.tsx) loads on demand through LazyComposer.tsx.
import { cleanSignature } from '../../lib/sanitize';
import type { Address } from '../../lib/types';

export interface ComposeAttachment {
  key: string;
  attachmentId?: number; // already on the draft, or an attachment of a forwarded message
  uploadId?: string;
  filename: string;
  size: number;
  progress?: number;
}

export interface ComposeState {
  key: string;
  mailboxId: number;
  from: string;
  to: Address[];
  cc: Address[];
  bcc: Address[];
  subject: string;
  html: string;
  replyToMessageId?: number | null;
  attachments: ComposeAttachment[];
  draftId?: number;
  title?: string;
  intercom?: boolean; // internal mail to users of this server; From shows "Intercom"
  threadId?: number; // the conversation a reply or forward was started from ("someone is replying")
}

export interface SendRequest {
  state: ComposeState;
  draftId: number;
  sendAt?: number | null;
}

export const SIGNATURE_MARK = 'data-oi-signature';

// Where quoted history starts: the "On … wrote:" line before a reply's blockquote, or the
// forwarded-message marker.
const startsQuote = (el: Element) =>
  el.tagName === 'P' &&
  ((/^On .{4,200} wrote:$/.test(el.textContent ?? '') && el.nextElementSibling?.tagName === 'BLOCKQUOTE') || (el.textContent ?? '').startsWith('---------- Forwarded message'));

// "{email}" in a signature becomes the address the message is sent from, so one signature fits
// every inbox (hello@, sales@…) and follows a change of From. HTML-escaped, so it is safe in text
// and in attributes (mailto: links).
export function fillSignature(signature: string, from?: string): string {
  if (!from) return signature;
  const esc = from.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  return signature.replace(/\{\s*email\s*\}/gi, esc);
}

// Puts the mailbox's signature in a message, replacing the one already there. Only a top-level
// signature above the quoted history is ours: a quoted message sent from OpenInbox has its own.
// `from` fills in "{email}" (see fillSignature).
export function withSignature(html: string, signature: string, from?: string): string {
  const t = document.createElement('template');
  t.innerHTML = html;
  const top = [...t.content.children];
  const quote = top.findIndex(startsQuote);
  top
    .slice(0, quote >= 0 ? quote : undefined)
    .filter((el) => el.hasAttribute(SIGNATURE_MARK))
    .pop()
    ?.remove();
  if (signature.trim()) {
    const block = document.createElement('div');
    block.setAttribute(SIGNATURE_MARK, '1');
    block.innerHTML = `<p>-- </p>${cleanSignature(fillSignature(signature, from))}`;
    // Above quoted history, like most clients.
    t.content.insertBefore(block, [...t.content.children].find(startsQuote) ?? null);
    // Always leave a paragraph above it to write in. Without one, a new message is only the
    // signature block, and the first key typed replaced the whole block (the signature vanished
    // and was never sent).
    if (!block.previousElementSibling) t.content.insertBefore(document.createElement('p'), block);
  }
  return t.innerHTML;
}

// The part of a message worth keeping as a template: no signature, no quoted history.
export function templateBody(html: string): string {
  const t = document.createElement('template');
  t.innerHTML = html;
  t.content.querySelectorAll(`[${SIGNATURE_MARK}]`).forEach((e) => e.remove());
  const kids = [...t.content.children];
  const i = kids.findIndex(startsQuote);
  if (i >= 0) kids.slice(i).forEach((e) => e.remove());
  return t.innerHTML.trim();
}

// Whether a message has nothing written in it yet (only a signature and/or quoted history).
export function isBlankBody(html: string): boolean {
  const t = document.createElement('template');
  t.innerHTML = templateBody(html);
  return !(t.content.textContent ?? '').trim();
}
