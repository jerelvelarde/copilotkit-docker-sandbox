"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { ApiError, fetchSandboxes } from "@/lib/api-client";
import type { SandboxSummary } from "@/lib/sandbox-shared";

const POLL_INTERVAL_MS = 5_000;

export interface SandboxesState {
  sandboxes: SandboxSummary[];
  workspaceRoot: string | null;
  error: { kind: string; message: string } | null;
  isLoading: boolean;
  refresh: () => Promise<void>;
}

/**
 * Polls `docker sandbox ls --json` so the dashboard and the agent's context both track
 * live host state. A sandbox can change state from outside this app (someone runs the
 * CLI in a terminal), so polling is the only honest option — there is no event stream.
 */
export function useSandboxes(): SandboxesState {
  const [sandboxes, setSandboxes] = useState<SandboxSummary[]>([]);
  const [workspaceRoot, setWorkspaceRoot] = useState<string | null>(null);
  const [error, setError] = useState<{ kind: string; message: string } | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  /** Guards against overlapping polls when the CLI is slow. */
  const inFlight = useRef(false);
  const mounted = useRef(true);

  const refresh = useCallback(async () => {
    if (inFlight.current) return;
    inFlight.current = true;

    try {
      const data = await fetchSandboxes();
      if (!mounted.current) return;
      setSandboxes(data.sandboxes);
      setWorkspaceRoot(data.workspaceRoot);
      setError(null);
    } catch (err) {
      if (!mounted.current) return;
      // Surface it — a silently empty dashboard reads as "no sandboxes", which is a lie.
      setError(
        err instanceof ApiError
          ? { kind: err.kind, message: err.message }
          : { kind: "internal", message: err instanceof Error ? err.message : String(err) },
      );
    } finally {
      inFlight.current = false;
      if (mounted.current) setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    mounted.current = true;

    // Both the first read and every poll go through `tick`, so state is only ever set
    // from an async callback — never synchronously in the effect body, which would
    // cascade renders.
    const tick = () => void refresh();
    const initial = setTimeout(tick, 0);
    const interval = setInterval(tick, POLL_INTERVAL_MS);

    return () => {
      mounted.current = false;
      clearTimeout(initial);
      clearInterval(interval);
    };
  }, [refresh]);

  return { sandboxes, workspaceRoot, error, isLoading, refresh };
}
