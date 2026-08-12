import { fail, ok } from "@/lib/http";
import { readNetworkLog } from "@/lib/sandbox";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** `docker sandbox network log` is global — there is no per-sandbox variant. */
export async function GET(request: Request) {
  try {
    const raw = new URL(request.url).searchParams.get("limit");
    const limit = raw ? Number(raw) : 100;
    return ok(await readNetworkLog(limit));
  } catch (err) {
    return fail(err);
  }
}
