import { actor, errorResponse } from "@/lib/server/access";
import { AppError } from "@/lib/server/errors";
import { workspaceStore } from "@/lib/server/store";

export const runtime = "nodejs";

export async function GET(request: Request) {
  try {
    const owner = await actor();
    const term = new URL(request.url).searchParams.get("q")?.trim() ?? "";
    if (term.length < 2 || term.length > 160)
      throw new AppError("Enter between 2 and 160 characters to search.");
    const store = await workspaceStore(owner);
    return Response.json(
      { hits: await store.search(owner, term) },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return errorResponse(error);
  }
}
