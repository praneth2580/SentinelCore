import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode, Ref, SelectHTMLAttributes } from "react";

// ---- buttons ----

type Variant = "primary" | "secondary" | "ghost" | "danger";
type Size = "sm" | "md";

const VARIANTS: Record<Variant, string> = {
  primary: "bg-sodium text-night font-semibold hover:bg-[#ffb73d] active:bg-sodium-dim",
  secondary: "border border-bezel bg-console-raised text-phosphor hover:border-bezel-strong hover:bg-[#223244]",
  ghost: "text-haze hover:bg-console-raised hover:text-phosphor",
  danger: "bg-tally text-white font-semibold hover:bg-[#f05b60]",
};
const SIZES: Record<Size, string> = {
  sm: "h-8 gap-1.5 px-2.5 text-sm",
  md: "h-9 gap-2 px-3.5 text-sm",
};

export function Button({ variant = "secondary", size = "md", className = "", ...props }:
  ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: Size }) {
  return (
    <button
      className={`inline-flex shrink-0 items-center justify-center rounded-md font-medium transition-colors
                  disabled:pointer-events-none disabled:opacity-45 ${VARIANTS[variant]} ${SIZES[size]} ${className}`}
      {...props}
    />
  );
}

/** A square button holding only an icon; label is required for screen readers. */
export function IconButton({ label, active = false, className = "", children, ...props }:
  ButtonHTMLAttributes<HTMLButtonElement> & { label: string; active?: boolean }) {
  return (
    <button
      aria-label={label}
      title={label}
      aria-pressed={active}
      className={`inline-flex h-8 w-8 items-center justify-center rounded-md transition-colors
                  ${active ? "bg-console-raised text-sodium" : "text-haze hover:bg-console-raised hover:text-phosphor"} ${className}`}
      {...props}
    >
      {children}
    </button>
  );
}

// ---- form controls ----

const FIELD = `h-9 rounded-md border border-bezel bg-night px-3 text-base text-phosphor placeholder:text-haze-dim
               transition-colors outline-none hover:border-bezel-strong focus:border-sodium
               focus-visible:outline-none disabled:opacity-50`;

export function Input({ className = "", ...props }: InputHTMLAttributes<HTMLInputElement> & { ref?: Ref<HTMLInputElement> }) {
  return <input className={`${FIELD} ${className}`} {...props} />;
}

export function Select({ className = "", ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return <select className={`${FIELD} pr-8 ${className}`} {...props} />;
}

export function Field({ label, hint, children, className = "" }:
  { label: string; hint?: string; children: ReactNode; className?: string }) {
  return (
    <label className={`flex flex-col gap-1.5 ${className}`}>
      <span className="text-sm font-medium text-haze">{label}</span>
      {children}
      {hint && <span className="text-xs text-haze-dim">{hint}</span>}
    </label>
  );
}

/** An on/off switch. Same props as a checkbox. */
export function Toggle({ label, checked, onChange, disabled, hideLabel = false }:
  { label: string; checked: boolean; onChange: (checked: boolean) => void; disabled?: boolean; hideLabel?: boolean }) {
  return (
    <label className={`inline-flex cursor-pointer select-none items-center gap-2.5 text-sm ${disabled ? "opacity-50" : ""}`}>
      <input type="checkbox" className="peer sr-only" checked={checked} disabled={disabled}
             onChange={(e) => onChange(e.target.checked)} />
      <span aria-hidden="true"
            className="relative h-5 w-9 rounded-full bg-bezel transition-colors peer-checked:bg-sodium
                       peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-sodium
                       after:absolute after:top-0.5 after:left-0.5 after:h-4 after:w-4 after:rounded-full after:bg-phosphor
                       after:transition-transform peer-checked:after:translate-x-4 peer-checked:after:bg-night" />
      <span className={hideLabel ? "sr-only" : "text-phosphor"}>{label}</span>
    </label>
  );
}

// ---- surfaces ----

/** A raised panel. Title and actions are optional. */
export function Card({ title, actions, children, className = "", padded = true }:
  { title?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string; padded?: boolean }) {
  return (
    <section className={`rounded-xl border border-bezel/70 bg-console ${padded ? "p-5" : ""} ${className}`}>
      {(title || actions) && (
        <div className={`flex items-center gap-3 ${padded ? "mb-4" : "px-5 pt-4 pb-3"}`}>
          {title && <h2 className="font-display text-lg font-semibold tracking-wide text-phosphor">{title}</h2>}
          {actions && <div className="ml-auto flex items-center gap-2">{actions}</div>}
        </div>
      )}
      {children}
    </section>
  );
}
export const Panel = Card;

/** The heading of a page: a condensed title, an optional line of context, and actions on the right. */
export function PageHeader({ title, context, actions }: { title: string; context?: ReactNode; actions?: ReactNode }) {
  return (
    <header className="mb-5 flex flex-wrap items-end gap-x-6 gap-y-3">
      <div className="min-w-0">
        <h1 className="font-display text-2xl leading-none font-semibold tracking-tight text-phosphor">{title}</h1>
        {context && <p className="mt-2 text-sm text-haze">{context}</p>}
      </div>
      {actions && <div className="ml-auto flex flex-wrap items-center gap-2">{actions}</div>}
    </header>
  );
}

/** What to do when there's nothing to show. */
export function EmptyState({ icon, title, children, action }:
  { icon?: ReactNode; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-start gap-3 rounded-xl border border-dashed border-bezel px-6 py-10">
      {icon && <span className="text-haze-dim">{icon}</span>}
      <div>
        <p className="font-display text-lg font-semibold text-phosphor">{title}</p>
        {children && <p className="mt-1 max-w-prose text-sm text-haze">{children}</p>}
      </div>
      {action}
    </div>
  );
}

export function Notice({ tone = "info", children }: { tone?: "info" | "warn"; children: ReactNode }) {
  const tones = {
    info: "border-bezel bg-console-raised text-haze",
    warn: "border-sodium-dim/60 bg-sodium-wash text-[#f8cf86]",
  };
  return <div className={`rounded-lg border px-4 py-3 text-sm ${tones[tone]}`}>{children}</div>;
}

// ---- small things ----

type Tone = "neutral" | "signal" | "sodium" | "tally";
const BADGE_TONES: Record<Tone, string> = {
  neutral: "bg-console-raised text-haze ring-bezel",
  signal: "bg-signal-wash text-signal ring-signal/25",
  sodium: "bg-sodium-wash text-sodium ring-sodium/25",
  tally: "bg-tally-wash text-[#ff8d90] ring-tally/30",
};

export function Badge({ tone = "neutral", children }: { tone?: Tone; children: ReactNode }) {
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset ${BADGE_TONES[tone]}`}>
      {children}
    </span>
  );
}

export function ErrorText({ children }: { children: ReactNode }) {
  return children ? <p role="alert" className="text-sm text-[#ff8d90]">{children}</p> : null;
}

export function SuccessText({ children }: { children: ReactNode }) {
  return children ? <p role="status" className="text-sm text-signal">{children}</p> : null;
}

export function StatusDot({ status }: { status: "unknown" | "online" | "offline" }) {
  const styles = {
    online: "bg-signal shadow-[0_0_0_3px_rgb(70_201_139/0.18)]",
    offline: "bg-tally shadow-[0_0_0_3px_rgb(229_72_77/0.18)]",
    unknown: "bg-haze-dim",
  };
  const labels = { online: "Online", offline: "Offline", unknown: "Status unknown" };
  return <span className={`inline-block h-2 w-2 shrink-0 rounded-full ${styles[status]}`} role="img" aria-label={labels[status]} title={labels[status]} />;
}

/** Shared table styling: wrap a <table className={table.table}> in <div className={table.wrap}>. */
export const table = {
  wrap: "overflow-x-auto rounded-xl border border-bezel/70 bg-console",
  table: "w-full text-left text-sm",
  head: "border-b border-bezel text-haze",
  th: "px-4 py-3 font-medium whitespace-nowrap",
  row: "border-b border-bezel/50 last:border-0 hover:bg-console-raised/60",
  td: "px-4 py-3 align-middle",
};
