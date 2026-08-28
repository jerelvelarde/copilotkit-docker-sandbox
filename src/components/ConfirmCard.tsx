"use client";

import { useState } from "react";

import { Badge, Button, CodeBlock, Dot } from "@/components/ui";

type Status = "inProgress" | "executing" | "complete";

interface ConfirmCardProps {
  status: Status;
  /** Undefined outside `executing` — CopilotKit only supplies it while the run waits. */
  respond?: (result: unknown) => void;
  title: string;
  description: string;
  confirmLabel: string;
  /** The actual side effect. Runs only after the user clicks confirm. */
  action: () => Promise<string>;
  onSettled?: () => void;
}

/**
 * Approval gate for a destructive operation.
 *
 * This is the only code path to the stop/remove endpoints: the tools that render this
 * card are `useHumanInTheLoop` tools, which have no handler of their own. The agent can
 * request the action but cannot perform it, so the gate holds even if the model decides
 * not to ask politely first.
 *
 * Every branch must call `respond` exactly once — including denial and failure. A
 * missing `respond` hangs the run and leaves the thread locked server-side.
 */
export function ConfirmCard({
  status,
  respond,
  title,
  description,
  confirmLabel,
  action,
  onSettled,
}: ConfirmCardProps) {
  const [phase, setPhase] = useState<"idle" | "working" | "done">("idle");
  const [outcome, setOutcome] = useState<{ ok: boolean; text: string } | null>(null);

  async function confirm() {
    if (!respond) return;
    setPhase("working");

    try {
      const output = await action();
      setOutcome({ ok: true, text: output || "Done." });
      respond({ approved: true, output: output || "completed with no output" });
    } catch (err) {
      // Respond even on failure, or the agent waits forever.
      const message = err instanceof Error ? err.message : String(err);
      setOutcome({ ok: false, text: message });
      respond({ approved: true, failed: true, error: message });
    } finally {
      setPhase("done");
      onSettled?.();
    }
  }

  function deny() {
    if (!respond) return;
    setOutcome({ ok: false, text: "Denied by user. Nothing was changed." });
    setPhase("done");
    respond({ approved: false, reason: "The user denied this action." });
  }

  return (
    <div className="my-2 overflow-hidden rounded-lg border border-caution/40 bg-surface">
      <div className="flex items-center gap-2 border-b border-caution/30 bg-caution-soft px-3 py-2">
        <Dot tone="caution" />
        <span className="text-xs font-semibold tracking-tight text-caution">
          Authorisation required
        </span>
      </div>

      <div className="p-3">
        <p className="text-sm font-medium text-ink">{title}</p>
        <p className="mt-1 text-xs text-ink-muted">{description}</p>

        {outcome ? (
          <div className="mt-3 space-y-2">
            <Badge tone={outcome.ok ? "positive" : "neutral"}>
              {outcome.ok ? "authorised · completed" : "declined · no change"}
            </Badge>
            <CodeBlock className="max-h-32">{outcome.text}</CodeBlock>
          </div>
        ) : status !== "executing" || !respond ? (
          <p className="mt-3 text-xs text-ink-subtle">Preparing request…</p>
        ) : (
          <div className="mt-3 flex gap-2">
            <Button variant="danger" disabled={phase === "working"} onClick={() => void confirm()}>
              {phase === "working" ? "Working…" : confirmLabel}
            </Button>
            <Button variant="ghost" disabled={phase === "working"} onClick={deny}>
              Decline
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
