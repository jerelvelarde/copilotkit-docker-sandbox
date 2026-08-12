import { z } from "zod";

import { fail, ok, readJson } from "@/lib/http";
import { SandboxError, execInSandbox } from "@/lib/sandbox";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const execSchema = z.object({
  command: z.string().min(1),
  workdir: z.string().optional(),
  env: z.record(z.string(), z.string()).optional(),
});

/**
 * Runs an arbitrary shell command inside the sandbox. Intentionally unrestricted —
 * the microVM is the security boundary, and the host never parses the command string.
 */
export async function POST(request: Request, ctx: { params: Promise<{ name: string }> }) {
  try {
    const { name } = await ctx.params;

    const parsed = execSchema.safeParse(await readJson(request));
    if (!parsed.success) {
      throw new SandboxError(
        "bad-request",
        parsed.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; "),
      );
    }

    return ok(await execInSandbox({ sandbox: name, ...parsed.data }));
  } catch (err) {
    return fail(err);
  }
}
