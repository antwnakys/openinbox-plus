// Show or hide the mail menu on computers (the button next to the logo). Kept in this browser.
import { useSyncExternalStore } from 'react';
import { storageGet, storageSet } from './utils';

const KEY = 'oi.sidebarHidden';
let hidden = storageGet<boolean>(KEY, false);
const listeners = new Set<() => void>();

export function setSidebarHidden(v: boolean): void {
  hidden = v;
  storageSet(KEY, v);
  for (const l of listeners) l();
}

export function useSidebarHidden(): boolean {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => hidden,
  );
}
