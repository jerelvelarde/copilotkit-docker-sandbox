import { z } from "zod";

import { fail, ok, readJson } from "@/lib/http";
import {
  SANDBOX_AGENTS,
  createSandbox,
  listSandboxes,
  workspaceRoot,
  SandboxError,
} from "@/lib/sandbox";

/** Subprocess spawning needs the Node runtime, not the edge one. */
export const runtime = "nodejs";
/** Sandbox state is live host state — never cache it. */
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return ok({ sandboxes: await listSandboxes(), workspaceRoot: workspaceRoot() });
  } catch (err) {
    return fail(err);
  }
}

const createSchema = z.object({
  agent: z.enum(SANDBOX_AGENTS),
  workspace: z.string().min(1),
  name: z.string().optional(),
  extraWorkspaces: z.array(z.string()).optional(),
});

export async function POST(request: Request) {
  try {
    const parsed = createSchema.safeParse(await readJson(request));
    if (!parsed.success) {
      throw new SandboxError(
        "bad-request",
        parsed.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; "),
      );
    }

    return ok(await createSandbox(parsed.data));
  } catch (err) {
    return fail(err);
  }
}
