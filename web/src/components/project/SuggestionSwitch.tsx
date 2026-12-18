'use client';

import { cn } from '@/lib/utils';

/** One on/off row: a label, one line of detail and a switch. Used for the account in Settings and for one app on its page. */
export function SuggestionSwitch({
  label,
  detail,
  checked,
  busy,
  disabled,
  error,
  onChange,
}: {
  label: string;
  detail?: string;
  checked: boolean;
  busy?: boolean;
  disabled?: boolean;
  error?: string | null;
  onChange: (next: boolean) => void;
}) {
  return (
    <div className="flex min-h-[52px] w-full items-center gap-3 px-1 py-2">
      <div className="min-w-0 flex-1">
        <p className="text-[15px]">{label}</p>
        {detail && <p className="mt-0.5 text-[13px] leading-snug text-muted">{detail}</p>}
        {error && <p role="alert" className="mt-1 text-[13px] text-danger">{error}</p>}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        disabled={busy || disabled}
        onClick={() => onChange(!checked)}
        className={cn(
          'relative h-7 w-12 shrink-0 rounded-full transition-colors disabled:opacity-60',
          checked ? 'bg-accent' : 'bg-border'
        )}
      >
        <span className={cn('absolute top-0.5 h-6 w-6 rounded-full bg-white transition-all', checked ? 'start-[22px]' : 'start-0.5')} />
      </button>
    </div>
  );
}
