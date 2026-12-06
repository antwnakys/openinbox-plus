import type { CSSProperties } from 'react';
import { LABEL_COLORS } from '../../../shared/constants';

// Label colors are CSS variables (index.css); unknown colors fall back to slate.
function token(color: string): string {
  return `var(--lab-${(LABEL_COLORS as readonly string[]).includes(color) ? color : 'slate'})`;
}

// For the small dot: style={labelDot(l.color)}.
export function labelDot(color: string): CSSProperties {
  return { background: token(color) };
}

// For a chip: className="label-chip" style={labelChip(l.color)}.
export function labelChip(color: string): CSSProperties {
  return { '--lab': token(color) } as CSSProperties;
}

// A colour per inbox, for its dot in the menu and its tag in All inboxes lists: the one an admin chose
// (Admin → Inboxes), else an automatic one (stable: by id order).
const INBOX_COLORS = ['blue', 'green', 'orange', 'violet', 'teal', 'pink', 'amber', 'red', 'slate', 'indigo'] as const;
export function inboxColor(mailboxes: { id: number; color?: string | null }[], id: number): string {
  const chosen = mailboxes.find((m) => m.id === id)?.color;
  if (chosen) return chosen;
  const i = [...mailboxes].map((m) => m.id).sort((a, b) => a - b).indexOf(id);
  return INBOX_COLORS[(i < 0 ? 0 : i) % INBOX_COLORS.length];
}

// Folders in tree order (each followed by the folders inside it), with their depth and full path.
export function folderTree<T extends { id: number; name: string; kind?: string; parentId?: number | null }>(labels: T[]): { folder: T; depth: number; path: string }[] {
  const folders = labels.filter((l) => l.kind === 'folder');
  const ids = new Set(folders.map((f) => f.id));
  const out: { folder: T; depth: number; path: string }[] = [];
  const walk = (parent: number | null, depth: number, prefix: string) => {
    for (const f of folders.filter((x) => (x.parentId && ids.has(x.parentId) ? x.parentId : null) === parent).sort((a, b) => a.name.localeCompare(b.name))) {
      const path = prefix ? `${prefix} / ${f.name}` : f.name;
      out.push({ folder: f, depth, path });
      if (depth < 8) walk(f.id, depth + 1, path);
    }
  };
  walk(null, 0, '');
  return out;
}
