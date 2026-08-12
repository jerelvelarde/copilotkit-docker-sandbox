"use client";

/**
 * Small shared primitives.
 *
 * CopilotKit's guidance is to reuse the app's UI kit for tool renders rather than
 * hand-rolling JSX. This app has no kit (Tailwind only), so these are the kit — defined
 * once here so every tool card and dashboard panel stays visually consistent.
 */

import type { ReactNode } from "react";

export function Panel({
  title,
  actions,
  children,
  className = "",
}: {
  title?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section
      className={`rounded-lg border border-neutral-200 bg-white dark:border-neutral-800 dark:bg-neutral-950 ${className}`}
    >
      {(title || actions) && (
        <header className="flex items-center justify-between gap-3 border-b border-neutral-200 px-4 py-2.5 dark:border-neutral-800">
          <h2 className="text-sm font-medium text-neutral-900 dark:text-neutral-100">{title}</h2>
          {actions}
        </header>
      )}
      {children}
    </section>
  );
}

const TONE_CLASSES = {
  neutral: "bg-neutral-100 text-neutral-700 dark:bg-neutral-800 dark:text-neutral-300",
  green: "bg-green-100 text-green-800 dark:bg-green-950 dark:text-green-300",
  amber: "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300",
  red: "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300",
  blue: "bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-300",
} as const;

export type Tone = keyof typeof TONE_CLASSES;

export function Badge({ tone = "neutral", children }: { tone?: Tone; children: ReactNode }) {
  return (
    <span
      className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ${TONE_CLASSES[tone]}`}
    >
      {children}
    </span>
  );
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
    default:
      "bg-neutral-900 text-white hover:bg-neutral-700 dark:bg-neutral-100 dark:text-neutral-900 dark:hover:bg-neutral-300",
    danger: "bg-red-600 text-white hover:bg-red-700",
    ghost:
      "border border-neutral-300 text-neutral-700 hover:bg-neutral-100 dark:border-neutral-700 dark:text-neutral-300 dark:hover:bg-neutral-800",
  } as const;

  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${variants[variant]}`}
    >
      {children}
    </button>
  );
}

/** Monospace block for command output. Scrolls on both axes; never widens the page. */
export function CodeBlock({ children, className = "" }: { children: string; className?: string }) {
  return (
    <pre
      className={`max-h-80 overflow-auto rounded-md bg-neutral-950 p-3 font-mono text-xs leading-relaxed whitespace-pre text-neutral-200 dark:bg-black ${className}`}
    >
      {children}
    </pre>
  );
}

/** Wrapper for CopilotKit tool renders so they read as part of the app, not the chat. */
export function ToolCard({
  label,
  tone = "neutral",
  children,
}: {
  label: ReactNode;
  tone?: Tone;
  children?: ReactNode;
}) {
  return (
    <div className="my-2 rounded-lg border border-neutral-200 bg-neutral-50 p-3 text-sm dark:border-neutral-800 dark:bg-neutral-900">
      <div className="mb-2 flex items-center gap-2">
        <Badge tone={tone}>{label}</Badge>
      </div>
      {children}
    </div>
  );
}

export function Spinner({ label }: { label: string }) {
  return (
    <span className="inline-flex items-center gap-2 text-xs text-neutral-500 dark:text-neutral-400">
      <span className="size-3 animate-spin rounded-full border-2 border-neutral-400 border-t-transparent" />
      {label}
    </span>
  );
}
