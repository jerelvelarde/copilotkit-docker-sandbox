import { fail, ok } from "@/lib/http";
import { removeSandbox } from "@/lib/sandbox";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Destructive. The agent cannot reach this without the user clicking Approve in the
 * `removeSandbox` human-in-the-loop card — that tool has no handler, so the click is
 * the only code path to here.
 */
export async function DELETE(_request: Request, ctx: { params: Promise<{ name: string }> }) {
  try {
    const { name } = await ctx.params;
    return ok({ output: await removeSandbox(name) });
  } catch (err) {
    return fail(err);
  }
}
