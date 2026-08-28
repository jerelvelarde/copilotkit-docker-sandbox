/**
 * Browser-side wrappers over the sandbox routes.
 *
 * Every call takes an optional AbortSignal so CopilotKit's `stopAgent` actually cancels
 * in-flight work instead of leaving a request racing the next turn.
 */

import type {
  ApiResponse,
  NetworkLog,
  NetworkPolicy,
  NetworkPolicyResult,
  SandboxSummary,
} from "./sandbox-shared";

export interface ExecResult {
  stdout: string;
  stderr: string;
  /** The inner command's exit status. Non-zero is a finding, not a transport failure. */
  exitCode: number;
}

/** Thrown for any non-ok envelope, carrying the server's error kind. */
export class ApiError extends Error {
  readonly kind: string;
  readonly detail?: string;

  constructor(kind: string, message: string, detail?: string) {
    super(message);
    this.name = "ApiError";
    this.kind = kind;
    this.detail = detail;
  }
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    headers: init?.body ? { "content-type": "application/json", ...init?.headers } : init?.headers,
  });

  let body: ApiResponse<T>;
  try {
    body = (await response.json()) as ApiResponse<T>;
  } catch {
    // A non-JSON response means something upstream of our handlers broke.
    throw new ApiError(
      "internal",
      `${init?.method ?? "GET"} ${url} returned ${response.status} with a non-JSON body`,
    );
  }

  if (!body.ok) throw new ApiError(body.error.kind, body.error.message, body.error.detail);
  return body.data;
}

export function fetchSandboxes(signal?: AbortSignal) {
  return request<{ sandboxes: SandboxSummary[]; workspaceRoot: string }>("/api/sandboxes", {
    signal,
  });
}

export function createSandbox(
  input: { agent: string; workspace: string; name?: string; extraWorkspaces?: string[] },
  signal?: AbortSignal,
) {
  return request<{ name?: string; output: string }>("/api/sandboxes", {
    method: "POST",
    body: JSON.stringify(input),
    signal,
  });
}

export function execInSandbox(
  sandbox: string,
  input: { command: string; workdir?: string; env?: Record<string, string> },
  signal?: AbortSignal,
) {
  return request<ExecResult>(`/api/sandboxes/${encodeURIComponent(sandbox)}/exec`, {
    method: "POST",
    body: JSON.stringify(input),
    signal,
  });
}

export function stopSandbox(sandbox: string, signal?: AbortSignal) {
  return request<{ output: string }>(`/api/sandboxes/${encodeURIComponent(sandbox)}/stop`, {
    method: "POST",
    signal,
  });
}

export function removeSandbox(sandbox: string, signal?: AbortSignal) {
  return request<{ output: string }>(`/api/sandboxes/${encodeURIComponent(sandbox)}`, {
    method: "DELETE",
    signal,
  });
}

export function fetchNetworkLog(limit: number, signal?: AbortSignal) {
  return request<NetworkLog>(`/api/network-log?limit=${limit}`, { signal });
}

export function setNetworkPolicy(
  sandbox: string,
  input: { policy?: NetworkPolicy; allowHosts?: string[]; blockHosts?: string[] },
  signal?: AbortSignal,
) {
  return request<NetworkPolicyResult>(
    `/api/sandboxes/${encodeURIComponent(sandbox)}/network-policy`,
    { method: "POST", body: JSON.stringify(input), signal },
  );
}
