// A bottom sheet for the phone layout: slides up over a dimmed screen, closes on a tap outside, with
// the iPhone's home bar kept clear.
import { useEffect, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { cn } from '../../lib/utils';

export function PhoneSheet({ open, onClose, children, label, className }: { open: boolean; onClose: () => void; children: ReactNode; label: string; className?: string }) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);
  if (!open) return null;
  return createPortal(
    <div className="fixed inset-0 z-50" role="dialog" aria-modal="true" aria-label={label}>
      <div className="absolute inset-0 bg-scrim animate-fade-in" onClick={onClose} />
      <div
        className={cn('absolute inset-x-0 bottom-0 max-h-[88vh] overflow-y-auto rounded-t-[22px] bg-surface shadow-pop animate-sheet-up phone-scroll', className)}
        style={{ paddingBottom: 'max(env(safe-area-inset-bottom), 12px)' }}
      >
        <div className="sticky top-0 z-10 flex justify-center bg-surface pt-2 pb-1.5">
          <span className="h-[5px] w-9 rounded-full bg-border-strong" />
        </div>
        {children}
      </div>
    </div>,
    document.body,
  );
}

// One tappable row in a sheet.
export function SheetItem({ icon, children, onClick, danger, hint, active }: { icon?: ReactNode; children: ReactNode; onClick: () => void; danger?: boolean; hint?: ReactNode; active?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'flex min-h-[52px] w-full items-center gap-3.5 px-5 text-left text-[16px] active:bg-surface-2 [&>svg]:h-5 [&>svg]:w-5 [&>svg]:shrink-0',
        danger ? 'text-danger' : 'text-fg [&>svg]:text-muted',
        active && 'font-semibold text-primary-text [&>svg]:text-primary-text',
      )}
    >
      {icon}
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {hint && <span className="shrink-0 text-[13px] text-faint">{hint}</span>}
    </button>
  );
}
