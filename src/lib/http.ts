/**
 * Uniform response envelope shared by every route handler and the API client.
 *
 * Failures carry the SandboxError `kind` through to the browser so the agent gets the
 * real reason ("Docker daemon is not running") instead of a generic 500.
 */

import { NextResponse } from "next/server";

import { SandboxError } from "./sandbox";
import type { ApiFailure, ApiResponse, SandboxErrorKind } from "./sandbox-shared";

/** HTTP status per error kind. `bad-request` is the client's fault; the rest are local env. */
const STATUS_BY_KIND: Record<SandboxErrorKind, number> = {
  "bad-request": 400,
  "cli-missing": 503,
  "docker-daemon-down": 503,
  timeout: 504,
  "cli-error": 502,
};

export function ok<T>(data: T): NextResponse<ApiResponse<T>> {
  return NextResponse.json({ ok: true, data });
}

export function fail(err: unknown): NextResponse<ApiFailure> {
  if (err instanceof SandboxError) {
    return NextResponse.json(
      { ok: false as const, error: { kind: err.kind, message: err.message, detail: err.detail } },
      { status: STATUS_BY_KIND[err.kind] },
    );
  }

  // Unexpected — log it server-side rather than dropping it, then report honestly.
  console.error("[api] unhandled error", err);
  return NextResponse.json(
    {
      ok: false as const,
      error: {
        kind: "internal" as const,
        message: err instanceof Error ? err.message : "Unexpected server error",
      },
    },
    { status: 500 },
  );
}

/** Parse a JSON body, converting malformed input into a `bad-request` SandboxError. */
export async function readJson(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new SandboxError("bad-request", "Request body must be valid JSON");
  }
}
