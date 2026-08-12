import { fail, ok } from "@/lib/http";
import { stopSandbox } from "@/lib/sandbox";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Gated behind the `stopSandbox` human-in-the-loop card. See the note in ../route.ts. */
export async function POST(_request: Request, ctx: { params: Promise<{ name: string }> }) {
  try {
    const { name } = await ctx.params;
    return ok({ output: await stopSandbox(name) });
  } catch (err) {
    return fail(err);
  }
}
