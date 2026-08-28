"use client";

/**
 * The console's UI kit.
 *
 * CopilotKit's guidance is to render tool output with the app's own components rather
 * than hand-rolled JSX, so that a tool result reads as part of the product. Everything
 * the chat renders is built from the primitives here, which is why they live in one file
 * and take their colours from the tokens in globals.css rather than literal Tailwind
 * palette classes.
 */

import type { ReactNode } from "react";

export function Panel({
  title,
  subtitle,
  actions,
  children,
  className = "",
}: {
  title?: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section
      className={`overflow-hidden rounded-lg border border-border-hair bg-surface ${className}`}
    >
      {(title || actions) && (
        <header className="flex items-center justify-between gap-3 border-b border-border-hair px-4 py-2.5">
          <div className="min-w-0">
            <h2 className="truncate text-sm font-semibold tracking-tight text-ink">{title}</h2>
            {subtitle && <p className="truncate text-xs text-ink-subtle">{subtitle}</p>}
          </div>
          {actions}
        </header>
      )}
      {children}
    </section>
  );
}

const TONE_CLASSES = {
  neutral: "bg-surface-sunken text-ink-muted ring-border-strong",
  positive: "bg-positive-soft text-positive ring-positive/20",
  caution: "bg-caution-soft text-caution ring-caution/20",
  negative: "bg-negative-soft text-negative ring-negative/20",
  accent: "bg-accent-soft text-accent ring-accent/20",
} as const;

export type Tone = keyof typeof TONE_CLASSES;

export function Badge({ tone = "neutral", children }: { tone?: Tone; children: ReactNode }) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded px-2 py-0.5 text-xs font-medium ring-1 ring-inset ${TONE_CLASSES[tone]}`}
    >
      {children}
    </span>
  );
}

/** Small filled circle. Carries the status meaning that colour alone would. */
export function Dot({ tone = "neutral" }: { tone?: Tone }) {
  const fills = {
    neutral: "bg-ink-subtle",
    positive: "bg-positive",
    caution: "bg-caution",
    negative: "bg-negative",
    accent: "bg-accent",
  } as const;
  return <span className={`size-1.5 shrink-0 rounded-full ${fills[tone]}`} />;
}

export function Button({
  onClick,
  disabled,
  variant = "default",
  children,
}: {
  onClick?: () => void;
  disabled?: boolean;
  variant?: "default" | "danger" | "ghost";
  children: ReactNode;
}) {
  const variants = {
    default: "bg-accent text-white hover:bg-accent/90",
    danger: "bg-negative text-white hover:bg-negative/90",
    ghost: "border border-border-strong bg-surface text-ink-muted hover:bg-surface-sunken",
  } as const;

  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${variants[variant]}`}
    >
      {children}
    </button>
  );
}

/** Label above a value, the way a statement labels a figure. */
export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-[11px] font-medium tracking-wide text-ink-subtle uppercase">{label}</dt>
      <dd className="mt-0.5 truncate text-sm text-ink">{children}</dd>
    </div>
  );
}

/** Monospace block for command output. Scrolls on both axes; never widens the page. */
export function CodeBlock({ children, className = "" }: { children: string; className?: string }) {
  return (
    <pre
      className={`max-h-72 overflow-auto rounded-md border border-border-hair bg-surface-inset p-3 font-mono text-xs leading-relaxed whitespace-pre text-ink-muted ${className}`}
    >
      {children}
    </pre>
  );
}

/** Wrapper for CopilotKit tool renders so they read as part of the app, not the chat. */
export function ToolCard({
  label,
  tone = "accent",
  meta,
  children,
}: {
  label: ReactNode;
  tone?: Tone;
  meta?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="my-2 overflow-hidden rounded-lg border border-border-hair bg-surface">
      <div className="flex items-center gap-2 border-b border-border-hair bg-surface-inset px-3 py-2">
        <Dot tone={tone} />
        <span className="text-xs font-semibold tracking-tight text-ink">{label}</span>
        {meta && <span className="ml-auto truncate text-[11px] text-ink-subtle">{meta}</span>}
      </div>
      <div className="p-3">{children}</div>
    </div>
  );
}

export function Spinner({ label }: { label: string }) {
  return (
    <span className="inline-flex items-center gap-2 text-xs text-ink-subtle">
      <span className="size-3 animate-spin rounded-full border-2 border-border-strong border-t-accent" />
      {label}
    </span>
  );
}

const MONEY = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
});

export function formatMoney(value: number): string {
  return MONEY.format(value);
}

/** An amount, signed and coloured. Debits read red, credits green, zero stays neutral. */
export function Money({ value, bold = false }: { value: number; bold?: boolean }) {
  const tone = value === 0 ? "text-ink" : value < 0 ? "text-negative" : "text-positive";
  return (
    <span className={`tnum ${tone} ${bold ? "font-semibold" : ""}`}>{formatMoney(value)}</span>
  );
}
