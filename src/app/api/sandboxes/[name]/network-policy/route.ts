import { z } from "zod";

import { fail, ok, readJson } from "@/lib/http";
import { SandboxError, setNetworkPolicy } from "@/lib/sandbox";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const policySchema = z.object({
  policy: z.enum(["allow", "deny"]).optional(),
  allowHosts: z.array(z.string()).max(100).optional(),
  blockHosts: z.array(z.string()).max(100).optional(),
});

/**
 * Set the egress policy for one sandbox.
 *
 * Not gated behind an approval card, unlike stop/remove: tightening egress is the safe
 * direction, and every host value is validated into argv by `setNetworkPolicy` rather
 * than trusted here.
 */
export async function POST(request: Request, ctx: { params: Promise<{ name: string }> }) {
  try {
    const { name } = await ctx.params;
    const parsed = policySchema.safeParse(await readJson(request));

    if (!parsed.success) {
      throw new SandboxError(
        "bad-request",
        parsed.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; "),
      );
    }

    return ok(await setNetworkPolicy({ sandbox: name, ...parsed.data }));
  } catch (err) {
    return fail(err);
  }
}
