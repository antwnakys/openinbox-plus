// Undo send: how long a sent message waits in the browser before it really goes out. Chosen in
// Settings → Appearance (or the phone's account sheet) and kept on this device, like Gmail's
// "Undo send" setting.
import { storageGet, storageSet } from './utils';

const KEY = 'oi.undoSend';
export const UNDO_CHOICES = [5, 10, 20, 30] as const;
export type UndoSeconds = (typeof UNDO_CHOICES)[number];
const DEFAULT: UndoSeconds = 10;

export function undoSeconds(): UndoSeconds {
  const v = storageGet<number>(KEY, DEFAULT);
  return (UNDO_CHOICES as readonly number[]).includes(v) ? (v as UndoSeconds) : DEFAULT;
}

export function setUndoSeconds(v: UndoSeconds): void {
  storageSet(KEY, v);
}
