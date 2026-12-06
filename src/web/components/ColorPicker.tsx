import { LABEL_COLORS } from '../../shared/constants';
import { labelDot } from '../pages/mail/labels';
import { cn } from '../lib/utils';

// A row of colour dots (the label colours). With `allowAuto`, a leading "Auto" choice means null:
// no colour chosen, the app picks one.
export function ColorPicker({ value, onChange, allowAuto }: { value: string | null; onChange: (c: string | null) => void; allowAuto?: boolean }) {
  return (
    <div className="flex flex-wrap items-center gap-1.5" role="radiogroup" aria-label="Colour">
      {allowAuto && (
        <button
          type="button"
          role="radio"
          aria-checked={value === null}
          onClick={() => onChange(null)}
          className={cn('h-6 rounded-full border border-border px-2 text-[11.5px] font-medium text-muted ring-2 ring-offset-2 ring-offset-surface', value === null ? 'ring-fg' : 'ring-transparent')}
        >
          Auto
        </button>
      )}
      {LABEL_COLORS.map((c) => (
        <button
          key={c}
          type="button"
          role="radio"
          aria-checked={value === c}
          onClick={() => onChange(c)}
          aria-label={c}
          title={c}
          className={cn('h-6 w-6 rounded-full ring-2 ring-offset-2 ring-offset-surface', value === c ? 'ring-fg' : 'ring-transparent')}
          style={labelDot(c)}
        />
      ))}
    </div>
  );
}
