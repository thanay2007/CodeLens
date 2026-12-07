import { after } from "next/server";
import {
  actor,
  errorResponse,
  readJson,
  sameOrigin,
} from "@/lib/server/access";
import { parseGitHubUrl } from "@/lib/github-url";
import { workspaceStore, summary } from "@/lib/server/store";
import { AppError } from "@/lib/server/errors";

export const runtime = "nodejs";
export const maxDuration = 300;

export async function GET() {
  try {
    const owner = await actor(),
      store = await workspaceStore(owner);
    after(() => store.flushVectorCleanup(owner));
    return Response.json(
      { repositories: await store.readHistory(owner) },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    sameOrigin(request);
    const owner = await actor(),
      body = await readJson(request, 1000);
    if (!body || typeof body.url !== "string" || body.url.length > 300)
      throw new AppError("Enter a public GitHub repository URL.");
    if (
      body.requestId !== undefined &&
      (typeof body.requestId !== "string" ||
        !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(
          body.requestId,
        ))
    )
      throw new AppError("Invalid analysis request ID.");
    let parsed;
    try {
      parsed = parseGitHubUrl(body.url);
    } catch (error) {
      throw new AppError((error as Error).message);
    }
    const store = await workspaceStore(owner);
    const repo = await store.create(
      owner,
      `https://github.com/${parsed.owner}/${parsed.repo}`,
      `${parsed.owner}/${parsed.repo}`,
      body.requestId,
    );
    after(async () => {
      if (repo.status === "queued") {
        const { runIngestion } = await import("@/lib/server/ingestion");
        await runIngestion(owner, repo.id, store);
      }
      await store.flushVectorCleanup(owner);
    });
    return Response.json(summary(repo), { status: 202 });
  } catch (error) {
    return errorResponse(error);
  }
}
